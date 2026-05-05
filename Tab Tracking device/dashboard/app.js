// ============================================================================
// Constants & Configuration
// ============================================================================

const CONFIG = {
  STORAGE_KEYS: {
    TOKEN: "ai_tracker_admin_token",
    USER: "ai_tracker_admin_user",
    API_BASE: "ai_tracker_api_base_url",
  },
  MAX_ALERTS: 120,
};

// ============================================================================
// DOM Elements Manager
// ============================================================================

class DOMElements {
  constructor() {
    const selectors = {
      loginCard: "loginCard",
      dashboard: "dashboard",
      loginForm: "loginForm",
      username: "username",
      password: "password",
      loginError: "loginError",
      sessionUser: "sessionUser",
      logoutBtn: "logoutBtn",
      totalCount: "totalCount",
      uniqueUsers: "uniqueUsers",
      onlineUsers: "onlineUsers",
      aiActiveUsers: "aiActiveUsers",
      usageTableBody: "usageTableBody",
      presenceTableBody: "presenceTableBody",
      alertsList: "alertsList",
      blockToggle: "blockToggle",
      blockLabel: "blockLabel",
      inviteForm: "inviteForm",
      inviteUsername: "inviteUsername",
      inviteTtlHours: "inviteTtlHours",
      inviteQuery: "inviteQuery",
      inviteTokenOutput: "inviteTokenOutput",
      copyInviteTokenBtn: "copyInviteTokenBtn",
      inviteStatus: "inviteStatus",
    };

    Object.entries(selectors).forEach(([key, id]) => {
      this[key] = document.getElementById(id);
    });
  }

  toggleVisibility(element, show) {
    element?.classList.toggle("hidden", !show);
  }

  setText(element, text) {
    if (element) element.textContent = text;
  }

  setClass(element, className, active = true) {
    if (element) element.classList.toggle(className, active);
  }
}

// ============================================================================
// Storage Service - ES6
// ============================================================================

class StorageService {
  static getToken() {
    return localStorage.getItem(CONFIG.STORAGE_KEYS.TOKEN);
  }

  static getUser() {
    try {
      const raw = localStorage.getItem(CONFIG.STORAGE_KEYS.USER);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  static setSession(token, user) {
    localStorage.setItem(CONFIG.STORAGE_KEYS.TOKEN, token);
    localStorage.setItem(CONFIG.STORAGE_KEYS.USER, JSON.stringify(user));
  }

  static clearSession() {
    localStorage.removeItem(CONFIG.STORAGE_KEYS.TOKEN);
    localStorage.removeItem(CONFIG.STORAGE_KEYS.USER);
  }
}

// ============================================================================
// API Service - ES6
// ============================================================================

class APIService {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
  }

  static sanitizeUrl(url) {
    const trimmed = String(url ?? "").trim();
    if (!trimmed) return "";

    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${ trimmed }`;

    try {
      return new URL(withProtocol).origin;
    } catch {
      return "";
    }
  }

  static resolveBaseUrl() {
    const params = new URLSearchParams(window.location.search);
    const queryUrl = this.sanitizeUrl(params.get("apiBase"));

    if (queryUrl) {
      localStorage.setItem(CONFIG.STORAGE_KEYS.API_BASE, queryUrl);
      return queryUrl;
    }

    const storedUrl = this.sanitizeUrl(localStorage.getItem(CONFIG.STORAGE_KEYS.API_BASE));
    if (storedUrl) return storedUrl;

    if (window.location.protocol.startsWith("http") && window.location.port === "4000") {
      return window.location.origin;
    }

    return "http://localhost:4000";
  }

  getAuthHeaders(customHeaders = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...customHeaders,
    };

    const token = StorageService.getToken();
    if (token) {
      headers.Authorization = `Bearer ${ token }`;
    }

    return headers;
  }

  async fetch(path, options = {}) {
    const { headers: customHeaders, ...restOptions } = options;
    const headers = this.getAuthHeaders(customHeaders);

    const response = await fetch(`${ this.baseUrl }${ path }`, {
      ...restOptions,
      headers,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error ?? `Request failed (${ response.status })`);
    }

    return data;
  }

  async login(username, password) {
    return this.fetch("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
  }

  async getLogs() {
    return this.fetch("/admin/logs");
  }

  async getStats() {
    return this.fetch("/admin/stats");
  }

  async getPolicy() {
    return this.fetch("/admin/policy");
  }

  async getUsers() {
    return this.fetch("/admin/users");
  }

  async updatePolicy(blockAI) {
    return this.fetch("/admin/policy", {
      method: "POST",
      body: JSON.stringify({ blockAI }),
    });
  }

  async generateInvite(username, ttlHours) {
    return this.fetch("/admin/invites", {
      method: "POST",
      body: JSON.stringify({ username, ttlHours }),
    });
  }
}


// ============================================================================
// UI Service - ES6
// ============================================================================

class UIService {
  constructor(dom) {
    this.dom = dom;
  }

  showLogin(errorText = "") {
    this.dom.toggleVisibility(this.dom.loginCard, true);
    this.dom.toggleVisibility(this.dom.dashboard, false);

    if (errorText) {
      this.dom.toggleVisibility(this.dom.loginError, true);
      this.dom.setText(this.dom.loginError, errorText);
    } else {
      this.dom.toggleVisibility(this.dom.loginError, false);
    }
  }

  showDashboard(user) {
    this.dom.setText(this.dom.sessionUser, `Logged in: ${ user.username }`);
    this.dom.toggleVisibility(this.dom.loginCard, false);
    this.dom.toggleVisibility(this.dom.dashboard, true);
  }

  setInviteStatus(text, isError = false) {
    if (!this.dom.inviteStatus) return;
    this.dom.setText(this.dom.inviteStatus, text);
    this.dom.inviteStatus.style.color = isError ? "#ef4444" : "#64748b";
  }

  formatTime(dateValue) {
    const dt = new Date(dateValue);
    return Number.isNaN(dt.getTime()) ? dateValue : dt.toLocaleString();
  }

  createStatusPill(text, type) {
    const pill = document.createElement("span");
    pill.className = `pill ${ type }`;
    pill.textContent = text;
    return pill;
  }

  clearTable(tableBody) {
    tableBody.innerHTML = "";
  }

  addTableRow(tableBody, columns) {
    const row = document.createElement("tr");
    row.innerHTML = columns.map(col => `<td>${ col }</td>`).join("");
    tableBody.appendChild(row);
  }

  renderStats(stats) {
    const { total = 0, uniqueUsers: unique = 0, perUser = [] } = stats;

    this.dom.setText(this.dom.totalCount, String(total));
    this.dom.setText(this.dom.uniqueUsers, String(unique));

    this.clearTable(this.dom.usageTableBody);

    if (!perUser.length) {
      const row = document.createElement("tr");
      row.innerHTML = '<td colspan="2" class="muted">No usage data yet.</td>';
      this.dom.usageTableBody.appendChild(row);
      return;
    }

    perUser.forEach(({ username, count }) => {
      this.addTableRow(this.dom.usageTableBody, [username, String(count)]);
    });
  }

  renderPresence(presence) {
    const { onlineCount = 0, aiActiveCount = 0, users = [] } = presence;

    this.dom.setText(this.dom.onlineUsers, String(onlineCount));
    this.dom.setText(this.dom.aiActiveUsers, String(aiActiveCount));

    this.clearTable(this.dom.presenceTableBody);

    if (!users.length) {
      const row = document.createElement("tr");
      row.innerHTML = '<td colspan="5" class="muted">No users detected yet.</td>';
      this.dom.presenceTableBody.appendChild(row);
      return;
    }

    users.forEach((user) => {
      const { username, aiActive, isOnline, lastAiUrl = "-", lastSeenAt } = user;
      const row = document.createElement("tr");

      if (aiActive) row.classList.add("user-row-ai-active");

      const aiStatus = aiActive
        ? this.createStatusPill("Using AI", "red").outerHTML
        : this.createStatusPill("Idle", "gray").outerHTML;

      const extensionStatus = isOnline
        ? this.createStatusPill("Connected", "green").outerHTML
        : this.createStatusPill("Disconnected", "gray").outerHTML;

      const lastSeen = lastSeenAt ? this.formatTime(lastSeenAt) : "-";

      row.innerHTML = `
        <td>${ username }</td>
        <td>${ aiStatus }</td>
        <td>${ extensionStatus }</td>
        <td>${ lastAiUrl }</td>
        <td>${ lastSeen }</td>
      `;

      this.dom.presenceTableBody.appendChild(row);
    });
  }

  setPolicyState(enabled) {
    this.dom.blockToggle.checked = enabled;
    this.dom.setText(this.dom.blockLabel, enabled ? "Enabled" : "Disabled");
    this.dom.setClass(this.dom.blockLabel, "ok", enabled);
  }

  renderAlerts(logs) {
    this.dom.alertsList.innerHTML = "";
    logs.slice(0, CONFIG.MAX_ALERTS).forEach(event => this.addAlert(event, false));
  }

  addAlert(event, prepend = true) {
    const item = document.createElement("li");
    item.className = "alert-item";

    if (event.kind === "status") {
      const statusClass = event.status === "connected" ? "status-connected" : "status-disconnected";
      item.classList.add(statusClass);
    }

    if (event.kind === "ai" && event.active) {
      item.classList.add("status-disconnected");
    }

    const timeValue = event.timestamp ?? event.lastSeenAt ?? "";
    const readableTime = this.formatTime(timeValue);
    const title = event.username ?? "unknown";

    let detail = event.url ?? "";

    if (event.kind === "status") {
      const action = event.status === "connected" ? "Extension connected" : "Extension disconnected";
      detail = `${ action }${ event.reason ? ` (${ event.reason })` : "" }`;
      if (event.lastSeenAt) {
        detail += ` | last seen: ${ this.formatTime(event.lastSeenAt) }`;
      }
    } else if (event.kind === "ai") {
      const action = event.active ? "AI usage started" : "AI usage stopped";
      detail = `${ action }${ event.url ? ` | ${ event.url }` : "" }${ event.reason ? ` (${ event.reason })` : "" }`;
    }

    item.innerHTML = `
      <div class="alert-top"><strong>${ title }</strong><span>${ readableTime }</span></div>
      <div>${ detail }</div>
    `;

    if (prepend) {
      this.dom.alertsList.prepend(item);
    } else {
      this.dom.alertsList.append(item);
    }

    while (this.dom.alertsList.children.length > CONFIG.MAX_ALERTS) {
      this.dom.alertsList.removeChild(this.dom.alertsList.lastChild);
    }
  }
}

// ============================================================================
// Socket Service - ES6
// ============================================================================

class SocketService {
  constructor(baseUrl, ui) {
    this.baseUrl = baseUrl;
    this.ui = ui;
    this.socket = null;
  }

  connect(onError) {
    this.socket = io(this.baseUrl, {
      auth: {
        token: StorageService.getToken(),
      },
    });

    this.socket.on("tracking_event", event => this.ui.addAlert(event));
    this.socket.on("stats_update", stats => this.ui.renderStats(stats));
    this.socket.on("policy_update", policy => this.ui.setPolicyState(Boolean(policy.blockAIWebsites)));
    this.socket.on("presence_update", presence => this.ui.renderPresence(presence));
    this.socket.on("user_status_event", event => this.ui.addAlert({ ...event, kind: "status" }));
    this.socket.on("user_ai_activity_event", event => this.ui.addAlert({ ...event, kind: "ai" }));
    this.socket.on("connect_error", onError);
  }

  disconnect() {
    this.socket?.disconnect();
    this.socket = null;
  }
}

// ============================================================================
// Main Application - ES6
// ============================================================================

class AdminDashboard {
  constructor() {
    this.dom = new DOMElements();
    this.api = new APIService(APIService.resolveBaseUrl());
    this.ui = new UIService(this.dom);
    this.socket = new SocketService(this.api.baseUrl, this.ui);
    this.isInitialized = false;

    this.initialize();
  }

  initialize() {
    this.attachEventListeners();
    this.bootstrap();
  }

  attachEventListeners() {
    this.dom.loginForm?.addEventListener("submit", e => this.handleLogin(e));
    this.dom.logoutBtn?.addEventListener("click", () => this.handleLogout());
    this.dom.blockToggle?.addEventListener("change", () => this.handlePolicyToggle());
    this.dom.inviteForm?.addEventListener("submit", e => this.handleGenerateInvite(e));
    this.dom.copyInviteTokenBtn?.addEventListener("click", () => this.handleCopyInvite());
  }

  async handleLogin(event) {
    event.preventDefault();
    this.dom.toggleVisibility(this.dom.loginError, false);

    const username = this.dom.username.value.trim();
    const password = this.dom.password.value.trim();

    try {
      const { user, token } = await this.api.login(username, password);

      if (user.role !== "admin") {
        throw new Error("Admin access required");
      }

      StorageService.setSession(token, user);
      this.ui.showDashboard(user);
      await this.loadDashboardData();
      this.socket.connect(() => this.handleSocketError());
    } catch (error) {
      const message =
        error.message === "Failed to fetch"
          ? `Failed to fetch backend | API: ${ this.api.baseUrl }`
          : error.message;
      this.ui.showLogin(message);
    }
  }

  handleLogout() {
    StorageService.clearSession();
    this.socket.disconnect();
    this.ui.showLogin();
  }

  handleSocketError() {
    StorageService.clearSession();
    this.socket.disconnect();
    this.ui.showLogin("Session expired. Login again.");
  }

  async handlePolicyToggle() {
    const { blockToggle } = this.dom;
    const enabled = blockToggle.checked;
    blockToggle.disabled = true;

    try {
      const response = await this.api.updatePolicy(enabled);
      this.ui.setPolicyState(Boolean(response.blockAIWebsites));
    } catch (error) {
      console.error("Policy update failed:", error);
      this.ui.setPolicyState(!enabled);
    } finally {
      blockToggle.disabled = false;
    }
  }

  async handleGenerateInvite(event) {
    event.preventDefault();

    const username = this.dom.inviteUsername.value.trim();
    const ttlHours = Number(this.dom.inviteTtlHours.value) || 24;

    if (!username) {
      this.ui.setInviteStatus("Invite username required", true);
      return;
    }

    this.ui.setInviteStatus("Generating invite...");

    try {
      const { inviteToken, optionsQuery } = await this.api.generateInvite(username, ttlHours);
      this.dom.setText(this.dom.inviteTokenOutput, inviteToken ?? "");
      this.dom.setText(this.dom.inviteQuery, optionsQuery ?? "");
      this.ui.setInviteStatus("Invite generated. Send token or options query to user.");
    } catch (error) {
      this.ui.setInviteStatus(error.message, true);
    }
  }

  async handleCopyInvite() {
    const value = this.dom.inviteTokenOutput.value || this.dom.inviteQuery.value;

    if (!value) {
      this.ui.setInviteStatus("No invite data to copy", true);
      return;
    }

    try {
      await navigator.clipboard.writeText(value);
      this.ui.setInviteStatus("Copied to clipboard.");
    } catch {
      this.ui.setInviteStatus("Copy failed. Try manual copy.", true);
    }
  }

  async loadDashboardData() {
    try {
      const [logsRes, statsRes, policyRes, presenceRes] = await Promise.all([
        this.api.getLogs(),
        this.api.getStats(),
        this.api.getPolicy(),
        this.api.getUsers(),
      ]);

      this.ui.renderAlerts(logsRes.logs ?? []);
      this.ui.renderStats(statsRes);
      this.ui.setPolicyState(Boolean(policyRes.blockAIWebsites));
      this.ui.renderPresence(presenceRes);
    } catch (error) {
      console.error("Failed to load dashboard data:", error);
    }
  }

  async bootstrap() {
    const token = StorageService.getToken();
    const user = StorageService.getUser();

    if (!token || !user) {
      this.ui.showLogin();
      return;
    }

    try {
      this.ui.showDashboard(user);
      await this.loadDashboardData();
      this.socket.connect(() => this.handleSocketError());
      this.isInitialized = true;
    } catch {
      StorageService.clearSession();
      this.ui.showLogin(`Please login. API: ${ this.api.baseUrl }`);
    }
  }
}

// ============================================================================
// Initialize Application
// ============================================================================

document.addEventListener("DOMContentLoaded", () => {
  new AdminDashboard();
});
