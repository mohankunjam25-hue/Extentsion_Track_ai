import {
  DEFAULT_SETTINGS,
  TRACKED_HOSTS,
  TRACK_COOLDOWN_MS,
  POLICY_SYNC_INTERVAL_MINUTES,
  POLICY_SYNC_ALARM,
  HEARTBEAT_INTERVAL_MINUTES,
  HEARTBEAT_ALARM,
  BLOCK_RULES,
} from "./config.js";

const recentEvents = new Map();
const aiTabUrlMap = new Map();
let lastConfigErrorLog = 0;
let lastAiActiveState = null;

function sanitizeBaseUrl(url) {
  let value = String(url || "").trim();
  if (!value) return "";

  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }

  try {
    const parsed = new URL(value);
    return parsed.origin.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function getApiBaseUrl(settings) {
  const baseUrl = sanitizeBaseUrl(settings.backendBaseUrl);
  if (baseUrl) {
    return baseUrl;
  }

  const now = Date.now();
  if (now - lastConfigErrorLog > 15000) {
    lastConfigErrorLog = now;
    console.error(
      "Backend URL invalid. Open extension options and set a valid Backend Base URL, e.g. http://localhost:4000"
    );
  }

  return "";
}

function isTrackedUrl(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return TRACKED_HOSTS.some(
      (tracked) => hostname === tracked || hostname.endsWith(`.${tracked}`)
    );
  } catch {
    return false;
  }
}

function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function cleanupRecentEvents(now) {
  for (const [key, ts] of recentEvents.entries()) {
    if (now - ts > TRACK_COOLDOWN_MS * 2) {
      recentEvents.delete(key);
    }
  }
}

function readToken(settings) {
  return String(settings.extensionToken || "").trim();
}

function hasInvite(settings) {
  return Boolean(String(settings.inviteToken || "").trim());
}

async function getSettings() {
  return chrome.storage.local.get(DEFAULT_SETTINGS);
}

async function registerWithInvite(settingsOverride) {
  const settings = settingsOverride || (await getSettings());
  const baseUrl = getApiBaseUrl(settings);
  const inviteToken = String(settings.inviteToken || "").trim();
  const username = String(settings.username || "").trim();

  if (!baseUrl || !inviteToken || !username) {
    return null;
  }

  try {
    const response = await fetch(`${baseUrl}/extension/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        inviteToken,
        username,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `register failed (${response.status})`);
    }

    if (!data.extensionToken) {
      throw new Error("register succeeded but token missing");
    }

    const nextSettings = {
      extensionToken: data.extensionToken,
      inviteToken: "",
      username: data.username || username,
      registeredAt: new Date().toISOString(),
      lastRegistrationError: "",
    };

    await chrome.storage.local.set(nextSettings);
    return { ...settings, ...nextSettings };
  } catch (error) {
    const message = error.message || String(error);
    await chrome.storage.local.set({ lastRegistrationError: message });
    console.error("Extension registration failed:", message);
    return null;
  }
}

async function ensureExtensionAuth(settingsOverride) {
  const settings = settingsOverride || (await getSettings());
  if (readToken(settings)) {
    return settings;
  }

  if (hasInvite(settings)) {
    const registered = await registerWithInvite(settings);
    if (registered && readToken(registered)) {
      return registered;
    }
  }

  const now = Date.now();
  if (now - lastConfigErrorLog > 15000) {
    lastConfigErrorLog = now;
    console.error(
      "Extension not registered. Open options page and set username + valid invite token."
    );
  }

  return null;
}

function buildAuthHeaders(settings, includeJson = false) {
  const token = readToken(settings);
  const headers = {
    Authorization: `Bearer ${token}`,
  };

  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }

  return headers;
}

async function updateUninstallUrl(settingsOverride) {
  const settings = settingsOverride || (await getSettings());
  const baseUrl = getApiBaseUrl(settings);
  const token = readToken(settings);

  if (!baseUrl || !token) {
    await chrome.runtime.setUninstallURL("");
    return;
  }

  const uninstallUrl = `${baseUrl}/extension/disconnect?token=${encodeURIComponent(
    token
  )}&reason=uninstall`;

  try {
    await chrome.runtime.setUninstallURL(uninstallUrl);
  } catch (error) {
    console.error("Unable to set uninstall URL:", error.message || error);
  }
}

async function sendPresence(reason = "heartbeat", settingsOverride) {
  const settings = await ensureExtensionAuth(settingsOverride);
  if (!settings) return;

  const baseUrl = getApiBaseUrl(settings);
  if (!baseUrl) return;

  try {
    await fetch(`${baseUrl}/presence`, {
      method: "POST",
      headers: buildAuthHeaders(settings, true),
      body: JSON.stringify({
        reason,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch (error) {
    console.error("Presence request failed:", error.message || error);
  }
}

async function sendAiActivityState(active, reason, url, settingsOverride) {
  const settings = await ensureExtensionAuth(settingsOverride);
  if (!settings) return;

  const baseUrl = getApiBaseUrl(settings);
  if (!baseUrl) return;

  try {
    await fetch(`${baseUrl}/activity`, {
      method: "POST",
      headers: buildAuthHeaders(settings, true),
      body: JSON.stringify({
        active: Boolean(active),
        reason: reason || null,
        url: url || null,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch (error) {
    console.error("AI activity request failed:", error.message || error);
  }
}

async function applyBlockingRules(enabled) {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: BLOCK_RULES.map((rule) => rule.id),
    addRules: enabled ? BLOCK_RULES : [],
  });

  await chrome.storage.local.set({ activeBlockAI: enabled });
}

async function syncPolicyAndApply(settingsOverride) {
  const baseSettings = settingsOverride || (await getSettings());
  let shouldBlock = Boolean(baseSettings.manualBlockAI);

  if (baseSettings.syncBlockPolicy) {
    const authSettings = await ensureExtensionAuth(baseSettings);
    if (authSettings) {
      const baseUrl = getApiBaseUrl(authSettings);
      if (baseUrl) {
        try {
          const response = await fetch(`${baseUrl}/policy`, {
            headers: buildAuthHeaders(authSettings),
          });

          if (response.ok) {
            const policy = await response.json();
            shouldBlock = Boolean(policy.blockAIWebsites);
            await chrome.storage.local.set({
              remoteBlockAI: shouldBlock,
              lastPolicySync: new Date().toISOString(),
            });
          }
        } catch (error) {
          console.error("Policy sync failed:", error.message || error);
        }
      }
    }
  }

  try {
    await applyBlockingRules(shouldBlock);
  } catch (error) {
    console.error("Failed to update blocking rules:", error.message || error);
  }
}

async function sendTrackingEvent(url) {
  if (!isTrackedUrl(url)) {
    return;
  }

  const settings = await ensureExtensionAuth();
  if (!settings) return;

  const baseUrl = getApiBaseUrl(settings);
  if (!baseUrl) return;

  const username = String(settings.username || "unknown").trim() || "unknown";
  const normalizedUrl = normalizeUrl(url);
  const dedupeKey = `${username}|${normalizedUrl}`;
  const now = Date.now();
  const lastSeen = recentEvents.get(dedupeKey);

  if (lastSeen && now - lastSeen < TRACK_COOLDOWN_MS) {
    return;
  }

  recentEvents.set(dedupeKey, now);
  cleanupRecentEvents(now);

  const payload = {
    url,
    timestamp: new Date(now).toISOString(),
  };

  try {
    await fetch(`${baseUrl}/track`, {
      method: "POST",
      headers: buildAuthHeaders(settings, true),
      body: JSON.stringify(payload),
    });
  } catch (error) {
    console.error("Tracking request failed:", error.message || error);
  }

  if (settings.syncBlockPolicy) {
    await syncPolicyAndApply(settings);
  }
}

function getAnyTrackedUrl() {
  const first = aiTabUrlMap.values().next();
  return first.done ? null : first.value;
}

async function reportAiTabActivity(reason, url, settingsOverride) {
  const active = aiTabUrlMap.size > 0;
  if (lastAiActiveState === active) {
    return;
  }

  lastAiActiveState = active;
  await sendAiActivityState(active, reason, url || getAnyTrackedUrl(), settingsOverride);
}

function handleTabStateUpdate(tabId, url, reason = "tab-updated") {
  if (!url || typeof tabId !== "number") return;

  if (isTrackedUrl(url)) {
    aiTabUrlMap.set(tabId, normalizeUrl(url));
    sendTrackingEvent(url);
  } else {
    aiTabUrlMap.delete(tabId);
  }

  reportAiTabActivity(reason, isTrackedUrl(url) ? normalizeUrl(url) : getAnyTrackedUrl());
}

async function rebuildTrackedTabs(reason = "rebuild") {
  aiTabUrlMap.clear();

  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number" && tab.url && isTrackedUrl(tab.url)) {
        aiTabUrlMap.set(tab.id, normalizeUrl(tab.url));
      }
    }
  } catch (error) {
    console.error("Failed to query tabs:", error.message || error);
  }

  await reportAiTabActivity(reason, getAnyTrackedUrl());
}

async function ensureDefaultsAndStart() {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const missing = {};

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (typeof existing[key] === "undefined") {
      missing[key] = value;
    }
  }

  if (Object.keys(missing).length > 0) {
    await chrome.storage.local.set(missing);
  }

  let settings = await getSettings();
  if (!readToken(settings) && hasInvite(settings)) {
    const registered = await registerWithInvite(settings);
    if (registered) {
      settings = registered;
    }
  }

  await updateUninstallUrl(settings);

  chrome.alarms.create(POLICY_SYNC_ALARM, {
    periodInMinutes: POLICY_SYNC_INTERVAL_MINUTES,
  });
  chrome.alarms.create(HEARTBEAT_ALARM, {
    periodInMinutes: HEARTBEAT_INTERVAL_MINUTES,
  });

  await sendPresence("connected", settings);
  await rebuildTrackedTabs("startup");
  await syncPolicyAndApply(settings);
}

chrome.runtime.onInstalled.addListener(() => {
  ensureDefaultsAndStart();
});

chrome.runtime.onStartup.addListener(() => {
  ensureDefaultsAndStart();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLICY_SYNC_ALARM) {
    syncPolicyAndApply();
    return;
  }

  if (alarm.name === HEARTBEAT_ALARM) {
    sendPresence("heartbeat");
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }

  const policyKeys = ["backendBaseUrl", "syncBlockPolicy", "manualBlockAI"];
  const authKeys = ["backendBaseUrl", "inviteToken", "extensionToken", "username"];

  const shouldResync = policyKeys.some((key) => key in changes);
  const authChanged = authKeys.some((key) => key in changes);

  if (authChanged) {
    getSettings().then(async (settings) => {
      let nextSettings = settings;
      if (!readToken(settings) && hasInvite(settings)) {
        const registered = await registerWithInvite(settings);
        if (registered) {
          nextSettings = registered;
        }
      }
      await updateUninstallUrl(nextSettings);
      await sendPresence("identity-updated", nextSettings);
      await rebuildTrackedTabs("identity-updated");
    });
  }

  if (shouldResync) {
    syncPolicyAndApply();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    handleTabStateUpdate(tabId, changeInfo.url, "tab-url-change");
    return;
  }

  if (changeInfo.status === "complete" && tab && tab.url) {
    handleTabStateUpdate(tabId, tab.url, "tab-complete");
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (aiTabUrlMap.has(tabId)) {
    aiTabUrlMap.delete(tabId);
    reportAiTabActivity("tab-removed", getAnyTrackedUrl());
  }
});

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId === 0 && details.url) {
    handleTabStateUpdate(details.tabId, details.url, "history-state");
  }
});

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId === 0 && details.url) {
    handleTabStateUpdate(details.tabId, details.url, "navigation-committed");
  }
});

ensureDefaultsAndStart();
