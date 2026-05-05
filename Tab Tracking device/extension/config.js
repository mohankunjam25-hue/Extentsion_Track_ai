export const DEFAULT_SETTINGS = {
  username: "user1",
  backendBaseUrl: "http://localhost:4000",
  inviteToken: "",
  extensionToken: "",
  syncBlockPolicy: true,
  manualBlockAI: false,
};

export const TRACKED_HOSTS = ["chat.openai.com", "chatgpt.com", "claude.ai"];
export const TRACK_COOLDOWN_MS = 12000;
export const POLICY_SYNC_INTERVAL_MINUTES = 1;
export const POLICY_SYNC_ALARM = "policy-sync-alarm";
export const HEARTBEAT_INTERVAL_MINUTES = 1;
export const HEARTBEAT_ALARM = "presence-heartbeat-alarm";

export const BLOCK_RULES = [
  {
    id: 1001,
    priority: 1,
    action: { type: "block" },
    condition: {
      urlFilter: "||chat.openai.com/",
      resourceTypes: ["main_frame"],
    },
  },
  {
    id: 1002,
    priority: 1,
    action: { type: "block" },
    condition: {
      urlFilter: "||chatgpt.com/",
      resourceTypes: ["main_frame"],
    },
  },
  {
    id: 1003,
    priority: 1,
    action: { type: "block" },
    condition: {
      urlFilter: "||claude.ai/",
      resourceTypes: ["main_frame"],
    },
  },
];
