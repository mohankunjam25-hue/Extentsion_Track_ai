import { DEFAULT_SETTINGS } from "./config.js";

const form = document.getElementById("settingsForm");
const usernameInput = document.getElementById("username");
const backendBaseUrlInput = document.getElementById("backendBaseUrl");
const inviteTokenInput = document.getElementById("inviteToken");
const registrationStatusInput = document.getElementById("registrationStatus");
const syncBlockPolicyInput = document.getElementById("syncBlockPolicy");
const manualBlockAIInput = document.getElementById("manualBlockAI");
const statusEl = document.getElementById("status");
const urlParams = new URLSearchParams(window.location.search);

let loadedSettings = null;

function showStatus(text, error = false) {
  statusEl.textContent = text;
  statusEl.style.color = error ? "#c62828" : "#1f7a1f";
}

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

function updateManualToggleState() {
  const usingPolicy = syncBlockPolicyInput.checked;
  manualBlockAIInput.disabled = usingPolicy;
}

function updateRegistrationStatus(settings, extra = {}) {
  const hasToken = Boolean(String(settings.extensionToken || "").trim());
  const lastError = extra.lastRegistrationError || "";

  if (hasToken) {
    registrationStatusInput.value = `Registered as ${settings.username}`;
    usernameInput.disabled = true;
    return;
  }

  usernameInput.disabled = false;
  if (lastError) {
    registrationStatusInput.value = `Not registered (${lastError})`;
    return;
  }

  registrationStatusInput.value = "Not registered";
}

async function applyLinkConfig() {
  const username = urlParams.get("username");
  const backendBaseUrl = urlParams.get("backend");
  const inviteToken = urlParams.get("invite");

  if (!username || !backendBaseUrl || !inviteToken) {
    return false;
  }

  const payload = {
    username: username.trim(),
    backendBaseUrl: sanitizeBaseUrl(backendBaseUrl),
    inviteToken: inviteToken.trim(),
    extensionToken: "",
    syncBlockPolicy: urlParams.get("syncPolicy") !== "false",
    manualBlockAI: urlParams.get("manualBlockAI") === "true",
  };

  await chrome.storage.local.set(payload);
  return true;
}

async function loadSettings() {
  const applied = await applyLinkConfig().catch(() => false);
  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const extra = await chrome.storage.local.get([
    "activeBlockAI",
    "lastPolicySync",
    "lastRegistrationError",
    "registeredAt",
  ]);

  loadedSettings = settings;

  usernameInput.value = settings.username;
  backendBaseUrlInput.value = sanitizeBaseUrl(settings.backendBaseUrl);
  inviteTokenInput.value = "";
  syncBlockPolicyInput.checked = Boolean(settings.syncBlockPolicy);
  manualBlockAIInput.checked = Boolean(settings.manualBlockAI);

  updateManualToggleState();
  updateRegistrationStatus(settings, extra);

  const syncInfo = extra.lastPolicySync ? ` | Last policy sync: ${extra.lastPolicySync}` : "";
  const regInfo = extra.registeredAt ? ` | Registered at: ${extra.registeredAt}` : "";
  const appliedMsg = applied ? " | Link config applied" : "";
  showStatus(`Active block mode: ${extra.activeBlockAI ? "ON" : "OFF"}${syncInfo}${regInfo}${appliedMsg}`);
}

syncBlockPolicyInput.addEventListener("change", () => {
  updateManualToggleState();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const username = usernameInput.value.trim() || DEFAULT_SETTINGS.username;
  const backendBaseUrl = sanitizeBaseUrl(backendBaseUrlInput.value);
  const inviteToken = inviteTokenInput.value.trim();

  if (!backendBaseUrl) {
    showStatus("Backend Base URL is required", true);
    return;
  }

  const currentToken = String((loadedSettings && loadedSettings.extensionToken) || "").trim();
  const usernameChanged = Boolean(loadedSettings && loadedSettings.username !== username);

  if (!currentToken && !inviteToken) {
    showStatus("Invite Token required for first registration", true);
    return;
  }

  if (currentToken && usernameChanged && !inviteToken) {
    showStatus("Username change requires a new Invite Token", true);
    return;
  }

  const payload = {
    username,
    backendBaseUrl,
    syncBlockPolicy: syncBlockPolicyInput.checked,
    manualBlockAI: manualBlockAIInput.checked,
  };

  if (inviteToken) {
    payload.inviteToken = inviteToken;
    payload.extensionToken = "";
    payload.lastRegistrationError = "";
  } else if (currentToken) {
    payload.extensionToken = currentToken;
    payload.inviteToken = "";
  }

  if (usernameChanged && inviteToken) {
    payload.registeredAt = "";
  }

  try {
    await chrome.storage.local.set(payload);
    showStatus("Settings saved. Registration will run in background.");
    await loadSettings();
  } catch {
    showStatus("Failed to save settings.", true);
  }
});

loadSettings();
