require("dotenv").config();

const path = require("path");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || "dev_jwt_secret_change_me";
const MAX_LOGS = Number(process.env.MAX_LOGS || 1000);
const DASHBOARD_ORIGIN = process.env.DASHBOARD_ORIGIN || "http://localhost:4000";
const PRESENCE_TIMEOUT_MS = Number(process.env.PRESENCE_TIMEOUT_MS || 90000);
const PRESENCE_CHECK_INTERVAL_MS = Number(process.env.PRESENCE_CHECK_INTERVAL_MS || 15000);
const INVITE_TOKEN_TTL_HOURS = Number(process.env.INVITE_TOKEN_TTL_HOURS || 24);
const EXTENSION_TOKEN_TTL_DAYS = Number(process.env.EXTENSION_TOKEN_TTL_DAYS || 30);
const AI_ACTIVE_TIMEOUT_MS = Number(process.env.AI_ACTIVE_TIMEOUT_MS || 180000);

const trackedHostnames = ["chat.openai.com", "chatgpt.com", "claude.ai"];
const dashboardDir = path.join(__dirname, "..", "dashboard");
const app = express();
const server = http.createServer(app);

function isAllowedOrigin(origin) {
  if (process.env.NODE_ENV !== "production") return true;
  if (!origin) return true;

  const normalizedOrigin = String(origin).trim().toLowerCase();
  if (normalizedOrigin === "null") return true;
  if (normalizedOrigin.startsWith("file://")) return true;
  if (normalizedOrigin.startsWith("chrome-extension://")) return true;

  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      return true;
    }
  } catch {
    return false;
  }

  const allowList = DASHBOARD_ORIGIN.split(",").map((item) => item.trim());
  return allowList.includes("*") || allowList.includes(origin);
}

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed"));
    },
    methods: ["GET", "POST"],
  },
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed"));
    },
  })
);
app.use(express.json());

const users = [
  {
    username: process.env.ADMIN_USER || "admin",
    password: process.env.ADMIN_PASS || "admin123",
    role: "admin",
  },
  { username: "user1", password: "user123", role: "user" },
  { username: "user2", password: "user123", role: "user" },
];

const logs = [];
const usageCounts = {};
const userPresence = new Map();
const knownUsers = new Map();
const usedInviteIds = new Set();
let blockAIWebsites = false;

for (const user of users) {
  if (user.role !== "admin") {
    ensureKnownUser(user.username);
  }
}

function isTrackedUrl(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return trackedHostnames.some(
      (tracked) => hostname === tracked || hostname.endsWith(`.${tracked}`)
    );
  } catch {
    return false;
  }
}

function cleanUsername(value) {
  return String(value || "").trim();
}

function ensureKnownUser(username, meta = {}) {
  const clean = cleanUsername(username);
  if (!clean) return null;

  if (!knownUsers.has(clean)) {
    knownUsers.set(clean, {
      username: clean,
      firstKnownAt: new Date().toISOString(),
      invitedAt: null,
      registeredAt: null,
      lastInviteIssuedAt: null,
    });
  }

  const entry = knownUsers.get(clean);

  if (meta.invitedAt) entry.invitedAt = meta.invitedAt;
  if (meta.registeredAt) entry.registeredAt = meta.registeredAt;
  if (meta.lastInviteIssuedAt) entry.lastInviteIssuedAt = meta.lastInviteIssuedAt;

  return entry;
}

function addLog(entry) {
  logs.unshift(entry);
  if (logs.length > MAX_LOGS) {
    logs.length = MAX_LOGS;
  }

  usageCounts[entry.username] = (usageCounts[entry.username] || 0) + 1;
}

function getStats() {
  const perUser = Object.entries(usageCounts)
    .map(([username, count]) => ({ username, count }))
    .sort((a, b) => b.count - a.count);

  const total = perUser.reduce((sum, row) => sum + row.count, 0);

  return {
    total,
    uniqueUsers: perUser.length,
    perUser,
  };
}

function createAdminToken(user) {
  return jwt.sign({ sub: user.username, role: user.role }, JWT_SECRET, {
    expiresIn: "12h",
  });
}

function createInviteToken(username, ttlHours) {
  const jti = crypto.randomUUID();
  return jwt.sign(
    {
      type: "invite",
      jti,
      username: username || null,
    },
    JWT_SECRET,
    {
      expiresIn: `${ttlHours}h`,
    }
  );
}

function createExtensionToken(username) {
  return jwt.sign(
    {
      type: "extension",
      sub: username,
    },
    JWT_SECRET,
    {
      expiresIn: `${EXTENSION_TOKEN_TTL_DAYS}d`,
    }
  );
}

function getPresenceSnapshot() {
  const users = Array.from(knownUsers.values())
    .map((knownEntry) => {
      const live = userPresence.get(knownEntry.username);

      return {
        username: knownEntry.username,
        isOnline: live ? live.isOnline : false,
        aiActive: live ? Boolean(live.aiActive) : false,
        firstSeenAt: live ? live.firstSeenAt : null,
        lastSeenAt: live ? live.lastSeenAt : null,
        lastAiAt: live ? live.lastAiAt : null,
        lastAiUrl: live ? live.lastAiUrl : null,
        lastReason: live ? live.lastReason || null : null,
        invitedAt: knownEntry.invitedAt,
        registeredAt: knownEntry.registeredAt,
      };
    })
    .sort((a, b) => {
      if (a.aiActive !== b.aiActive) {
        return a.aiActive ? -1 : 1;
      }

      if (a.isOnline !== b.isOnline) {
        return a.isOnline ? -1 : 1;
      }

      return a.username.localeCompare(b.username);
    });

  const onlineCount = users.filter((entry) => entry.isOnline).length;
  const aiActiveCount = users.filter((entry) => entry.aiActive).length;

  return {
    onlineCount,
    aiActiveCount,
    totalKnownUsers: users.length,
    users,
  };
}

function emitPresenceUpdate() {
  io.emit("presence_update", getPresenceSnapshot());
}

function emitStatusEvent({ username, status, reason, lastSeenAt }) {
  io.emit("user_status_event", {
    id: crypto.randomUUID(),
    username,
    status,
    reason,
    lastSeenAt: lastSeenAt || null,
    timestamp: new Date().toISOString(),
  });
}

function emitAiActivityEvent({ username, active, url, reason, at }) {
  io.emit("user_ai_activity_event", {
    id: crypto.randomUUID(),
    username,
    active: Boolean(active),
    url: url || null,
    reason: reason || null,
    timestamp: at || new Date().toISOString(),
  });
}

function ensurePresenceRecord(username) {
  ensureKnownUser(username);

  if (!userPresence.has(username)) {
    userPresence.set(username, {
      username,
      isOnline: false,
      firstSeenAt: null,
      lastSeenAt: null,
      lastSeenMs: 0,
      lastReason: null,
      aiActive: false,
      aiActiveSince: null,
      lastAiAt: null,
      lastAiMs: 0,
      lastAiUrl: null,
    });
  }

  return userPresence.get(username);
}

function markUserSeen(username, reason = "heartbeat", clientTimestamp) {
  const clean = cleanUsername(username);
  if (!clean) return false;

  const now = new Date();
  const clientDate = clientTimestamp ? new Date(clientTimestamp) : now;
  const seenAt = Number.isNaN(clientDate.getTime()) ? now : clientDate;

  const record = ensurePresenceRecord(clean);
  const wasOnline = record.isOnline;

  if (!record.firstSeenAt) {
    record.firstSeenAt = seenAt.toISOString();
  }

  record.isOnline = true;
  record.lastSeenAt = seenAt.toISOString();
  record.lastSeenMs = seenAt.getTime();
  record.lastReason = reason;

  if (!wasOnline) {
    emitStatusEvent({
      username: clean,
      status: "connected",
      reason,
      lastSeenAt: record.lastSeenAt,
    });
  }

  emitPresenceUpdate();
  return true;
}

function setUserAiState(username, active, options = {}) {
  const clean = cleanUsername(username);
  if (!clean) return false;

  const record = ensurePresenceRecord(clean);
  const atDate = options.at ? new Date(options.at) : new Date();
  const at = Number.isNaN(atDate.getTime()) ? new Date() : atDate;
  const nextState = Boolean(active);
  const stateChanged = record.aiActive !== nextState;

  record.aiActive = nextState;

  if (nextState) {
    if (!record.aiActiveSince) {
      record.aiActiveSince = at.toISOString();
    }
    record.lastAiAt = at.toISOString();
    record.lastAiMs = at.getTime();
    if (options.url) {
      record.lastAiUrl = String(options.url);
    }
  } else {
    record.aiActiveSince = null;
  }

  if (stateChanged || options.forceEmit) {
    emitAiActivityEvent({
      username: clean,
      active: nextState,
      url: record.lastAiUrl,
      reason: options.reason,
      at: at.toISOString(),
    });
  }

  emitPresenceUpdate();
  return true;
}

function markUserDisconnected(username, reason = "manual") {
  const clean = cleanUsername(username);
  if (!clean || !userPresence.has(clean)) return false;

  const record = userPresence.get(clean);
  if (!record.isOnline) return false;

  record.isOnline = false;
  record.lastReason = reason;
  if (record.aiActive) {
    setUserAiState(clean, false, {
      reason: "extension-disconnected",
      at: new Date().toISOString(),
      forceEmit: true,
    });
  }

  emitStatusEvent({
    username: clean,
    status: "disconnected",
    reason,
    lastSeenAt: record.lastSeenAt,
  });
  emitPresenceUpdate();
  return true;
}

function sweepOfflineUsers() {
  const now = Date.now();

  for (const record of userPresence.values()) {
    if (record.aiActive && now - record.lastAiMs > AI_ACTIVE_TIMEOUT_MS) {
      setUserAiState(record.username, false, {
        reason: "ai-inactive-timeout",
        at: new Date(now).toISOString(),
        forceEmit: true,
      });
    }

    if (!record.isOnline) continue;
    if (now - record.lastSeenMs > PRESENCE_TIMEOUT_MS) {
      markUserDisconnected(record.username, "heartbeat-timeout");
    }
  }
}

function readBearerToken(authHeader) {
  const value = String(authHeader || "");
  return value.startsWith("Bearer ") ? value.slice(7) : undefined;
}

function requireAdmin(req, res, next) {
  const token = readBearerToken(req.headers.authorization);

  if (!token) {
    return res.status(401).json({ error: "Missing bearer token" });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== "admin") {
      return res.status(403).json({ error: "Admin access required" });
    }

    req.user = payload;
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

function requireExtensionAuth(req, res, next) {
  const token = readBearerToken(req.headers.authorization);

  if (!token) {
    return res.status(401).json({ error: "Missing extension bearer token" });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type !== "extension" || !payload.sub) {
      return res.status(401).json({ error: "Invalid extension token" });
    }

    req.extensionUser = cleanUsername(payload.sub);
    req.extensionToken = token;
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired extension token" });
  }
}

io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;

  if (!token) {
    return next(new Error("Unauthorized"));
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== "admin") {
      return next(new Error("Unauthorized"));
    }

    socket.data.user = payload;
    return next();
  } catch {
    return next(new Error("Unauthorized"));
  }
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.post("/auth/login", (req, res) => {
  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({ error: "username and password are required" });
  }

  const user = users.find(
    (item) => item.username === username && item.password === password
  );

  if (!user) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const token = createAdminToken(user);
  return res.json({
    token,
    user: {
      username: user.username,
      role: user.role,
    },
    expiresIn: "12h",
  });
});

app.post("/admin/invites", requireAdmin, (req, res) => {
  const requestedUsername = cleanUsername(req.body && req.body.username);
  if (!requestedUsername) {
    return res.status(400).json({ error: "username is required" });
  }

  let ttlHours = Number((req.body && req.body.ttlHours) || INVITE_TOKEN_TTL_HOURS);
  if (!Number.isFinite(ttlHours)) {
    ttlHours = INVITE_TOKEN_TTL_HOURS;
  }

  ttlHours = Math.max(1, Math.min(168, Math.floor(ttlHours)));

  const inviteToken = createInviteToken(requestedUsername, ttlHours);
  const issuedAt = new Date().toISOString();
  ensureKnownUser(requestedUsername, {
    invitedAt: issuedAt,
    lastInviteIssuedAt: issuedAt,
  });
  emitPresenceUpdate();

  const backendBaseUrl = `${req.protocol}://${req.get("host")}`;
  const params = new URLSearchParams({
    username: requestedUsername,
    backend: backendBaseUrl,
    invite: inviteToken,
  });

  return res.json({
    username: requestedUsername,
    ttlHours,
    inviteToken,
    optionsQuery: `?${params.toString()}`,
    issuedAt,
  });
});

app.post("/extension/register", (req, res) => {
  const inviteToken = String((req.body && req.body.inviteToken) || "").trim();
  const requestedUsername = cleanUsername(req.body && req.body.username);

  if (!inviteToken) {
    return res.status(400).json({ error: "inviteToken is required" });
  }

  let invitePayload;
  try {
    invitePayload = jwt.verify(inviteToken, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: "Invalid or expired invite token" });
  }

  if (invitePayload.type !== "invite" || !invitePayload.jti) {
    return res.status(401).json({ error: "Invalid invite token" });
  }

  if (usedInviteIds.has(invitePayload.jti)) {
    return res.status(409).json({ error: "Invite token already used" });
  }

  const tokenUsername = cleanUsername(invitePayload.username);
  if (tokenUsername && requestedUsername && tokenUsername !== requestedUsername) {
    return res.status(403).json({ error: "Invite username mismatch" });
  }

  const finalUsername = tokenUsername || requestedUsername;
  if (!finalUsername) {
    return res.status(400).json({ error: "username is required" });
  }

  usedInviteIds.add(invitePayload.jti);
  const extensionToken = createExtensionToken(finalUsername);
  const registeredAt = new Date().toISOString();
  ensureKnownUser(finalUsername, { registeredAt });
  markUserSeen(finalUsername, "registered");

  return res.status(201).json({
    ok: true,
    username: finalUsername,
    extensionToken,
    expiresInDays: EXTENSION_TOKEN_TTL_DAYS,
    registeredAt,
  });
});

app.post("/track", requireExtensionAuth, (req, res) => {
  const { url, timestamp } = req.body || {};

  if (!url || !timestamp) {
    return res.status(400).json({ error: "url and timestamp are required" });
  }

  if (!isTrackedUrl(url)) {
    return res.status(202).json({ accepted: false, reason: "URL is not tracked" });
  }

  const username = req.extensionUser;
  const event = {
    id: crypto.randomUUID(),
    username,
    url: String(url),
    timestamp: String(timestamp),
    receivedAt: new Date().toISOString(),
  };

  markUserSeen(username, "activity", timestamp);
  setUserAiState(username, true, {
    url: event.url,
    reason: "ai-tab-opened",
    at: event.timestamp,
  });
  addLog(event);

  io.emit("tracking_event", event);
  io.emit("stats_update", getStats());

  return res.status(201).json({ ok: true });
});

app.post("/presence", requireExtensionAuth, (req, res) => {
  const { timestamp, reason } = req.body || {};
  const username = req.extensionUser;

  markUserSeen(username, reason || "heartbeat", timestamp);
  return res.json({ ok: true });
});

app.post("/activity", requireExtensionAuth, (req, res) => {
  const { active, url, timestamp, reason } = req.body || {};
  const username = req.extensionUser;

  if (typeof active !== "boolean") {
    return res.status(400).json({ error: "active must be boolean" });
  }

  setUserAiState(username, active, {
    url,
    reason: reason || (active ? "ai-active" : "ai-inactive"),
    at: timestamp || new Date().toISOString(),
    forceEmit: true,
  });

  return res.json({ ok: true });
});

app.post("/extension/disconnect", requireExtensionAuth, (req, res) => {
  const { reason } = req.body || {};
  markUserDisconnected(req.extensionUser, reason || "manual-disconnect");
  return res.json({ ok: true });
});

app.get("/extension/disconnect", (req, res) => {
  const token = String((req.query && req.query.token) || "").trim();
  const reason = String((req.query && req.query.reason) || "uninstall").trim();

  if (!token) {
    return res.status(400).send("Missing token");
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.type !== "extension" || !payload.sub) {
      return res.status(401).send("Invalid token");
    }

    markUserDisconnected(cleanUsername(payload.sub), reason || "uninstall");
    return res.status(200).send("User marked disconnected");
  } catch {
    return res.status(401).send("Invalid token");
  }
});

app.get("/policy", requireExtensionAuth, (_req, res) => {
  res.json({ blockAIWebsites });
});

app.get("/admin/logs", requireAdmin, (_req, res) => {
  res.json({ logs });
});

app.get("/admin/stats", requireAdmin, (_req, res) => {
  res.json(getStats());
});

app.get("/admin/policy", requireAdmin, (_req, res) => {
  res.json({ blockAIWebsites });
});

app.get("/admin/presence", requireAdmin, (_req, res) => {
  res.json(getPresenceSnapshot());
});

app.get("/admin/users", requireAdmin, (_req, res) => {
  res.json(getPresenceSnapshot());
});

app.post("/admin/policy", requireAdmin, (req, res) => {
  const { blockAI } = req.body || {};
  if (typeof blockAI !== "boolean") {
    return res.status(400).json({ error: "blockAI must be boolean" });
  }

  blockAIWebsites = blockAI;
  io.emit("policy_update", { blockAIWebsites });

  return res.json({ ok: true, blockAIWebsites });
});

app.use("/dashboard", express.static(dashboardDir));
app.get("/", (_req, res) => {
  res.redirect("/dashboard");
});

io.on("connection", (socket) => {
  socket.emit("stats_update", getStats());
  socket.emit("policy_update", { blockAIWebsites });
  socket.emit("presence_update", getPresenceSnapshot());
});

setInterval(sweepOfflineUsers, PRESENCE_CHECK_INTERVAL_MS);

server.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
