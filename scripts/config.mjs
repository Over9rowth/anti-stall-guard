import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, "..");

const FALLBACK_CONFIG = {
  defaultCommandTimeoutSeconds: 90,
  preToolDecision: "allow",
  maxAutoRetriesPerTurn: 2,
  retryBackoffMs: 3000,
  enableDesktopNotification: true,
  notifyOn: {
    unrecoverableError: true,
    retryExhausted: true,
    longTurnIdle: true,
    longTurnThresholdSeconds: 45,
  },
  autoContinueReasons: ["ERROR", "MAX_INVOCATIONS"],
  nonRetryableErrorPatterns: [
    "quota",
    "rate[\\s_-]?limit",
    "\\b429\\b",
    "resource_exhausted",
    "capacity",
    "unauthorized",
    "forbidden",
    "\\b401\\b",
    "\\b403\\b",
    "billing",
    "credit",
    "context[\\s_-]?length",
    "prompt[\\s_-]?too[\\s_-]?long",
    "invalid_api_key",
  ],
};

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function mergeConfig(base, override) {
  if (!override || typeof override !== "object") return base;
  return {
    ...base,
    ...override,
    notifyOn: {
      ...base.notifyOn,
      ...(override.notifyOn && typeof override.notifyOn === "object" ? override.notifyOn : {}),
    },
  };
}

export function loadConfig(options = {}) {
  const pluginConfigPath = options.pluginConfigPath || path.join(PLUGIN_ROOT, "config.json");
  const dataDir = options.dataDir ?? process.env.PLUGIN_DATA;
  const userConfigPath = options.userConfigPath || (dataDir ? path.join(dataDir, "config.json") : null);

  let cfg = mergeConfig(FALLBACK_CONFIG, readJsonSafe(pluginConfigPath));
  cfg = mergeConfig(cfg, readJsonSafe(userConfigPath));

  if (process.env.ANTI_STALL_TIMEOUT_SECONDS) {
    const n = Number(process.env.ANTI_STALL_TIMEOUT_SECONDS);
    if (Number.isFinite(n) && n >= 0) cfg.defaultCommandTimeoutSeconds = Math.floor(n);
  }
  if (process.env.ANTI_STALL_MAX_RETRIES) {
    const n = Number(process.env.ANTI_STALL_MAX_RETRIES);
    if (Number.isFinite(n) && n >= 0) cfg.maxAutoRetriesPerTurn = Math.floor(n);
  }
  if (process.env.ANTI_STALL_NOTIFY === "0" || process.env.ANTI_STALL_NOTIFY === "false") {
    cfg.enableDesktopNotification = false;
  } else if (process.env.ANTI_STALL_NOTIFY === "1" || process.env.ANTI_STALL_NOTIFY === "true") {
    cfg.enableDesktopNotification = true;
  }

  return cfg;
}
