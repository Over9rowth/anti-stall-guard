import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const MAX_TAIL_BYTES = 96 * 1024;
const STATE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STATE_ENTRIES = 120;

export function getStateFilePath(dataDir = process.env.PLUGIN_DATA) {
  if (dataDir) {
    return path.join(dataDir, "anti-stall-guard-state.json");
  }
  return path.join(os.tmpdir(), "antigravity-anti-stall-guard-state.json");
}

/**
 * Inspect only the tail of transcript.jsonl (O(1) memory) to find the latest USER_INPUT step.
 * Returns { stepIndex, createdAtMs, userText } or null if unavailable.
 */
export function inspectTranscriptTail(transcriptPath) {
  if (!transcriptPath) return null;
  try {
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) return null;

    const readSize = Math.min(stat.size, MAX_TAIL_BYTES);
    const offset = Math.max(0, stat.size - readSize);
    const fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(readSize);
    try {
      fs.readSync(fd, buf, 0, readSize, offset);
    } finally {
      fs.closeSync(fd);
    }

    const lines = buf.toString("utf8").split(/\r?\n/);
    // If we started mid-file, discard the first partial line
    const startIdx = offset > 0 ? 1 : 0;

    let lastUserStep = null;
    for (let i = lines.length - 1; i >= startIdx; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type === "USER_INPUT") {
        const ts = obj.created_at ? Date.parse(obj.created_at) : NaN;
        const raw = typeof obj.content === "string" ? obj.content : "";
        const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
        const userText = (m ? m[1] : raw).replace(/\s+/g, " ").trim();
        lastUserStep = {
          stepIndex: typeof obj.step_index === "number" ? obj.step_index : null,
          createdAtMs: Number.isFinite(ts) ? ts : null,
          userText: userText.slice(0, 120),
        };
        break;
      }
    }
    return lastUserStep;
  } catch {
    return null;
  }
}

export function buildTurnKey(payload, tailInfo) {
  const cid = payload?.conversationId || "unknown";
  if (tailInfo && tailInfo.stepIndex !== null) {
    return `${cid}:step-${tailInfo.stepIndex}`;
  }
  const inputHash = crypto
    .createHash("sha1")
    .update(String(payload?.lastUserInput || ""))
    .digest("hex")
    .slice(0, 10);
  const bucket = Math.floor(Date.now() / (10 * 60 * 1000));
  return `${cid}:h-${inputHash}-${bucket}`;
}

function readState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return { turns: {} };
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.turns && typeof parsed.turns === "object") {
      return parsed;
    }
  } catch {
    // ignore corrupted state file
  }
  return { turns: {} };
}

function writeState(stateFile, state) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const now = Date.now();
    const entries = Object.entries(state.turns || {}).filter(
      ([, v]) => v && typeof v.updatedAt === "number" && now - v.updatedAt < STATE_TTL_MS,
    );
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    const pruned = Object.fromEntries(entries.slice(0, MAX_STATE_ENTRIES));
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ turns: pruned }, null, 2), "utf8");
    fs.renameSync(tmp, stateFile);
  } catch {
    // best-effort state persistence
  }
}

export function getRetryCount(turnKey, stateFile = getStateFilePath()) {
  const state = readState(stateFile);
  return Number(state.turns?.[turnKey]?.retries || 0);
}

export function incrementRetryCount(turnKey, reason, stateFile = getStateFilePath()) {
  const state = readState(stateFile);
  const prev = state.turns?.[turnKey] || { retries: 0 };
  const nextRetries = Number(prev.retries || 0) + 1;
  state.turns[turnKey] = {
    retries: nextRetries,
    lastReason: String(reason || ""),
    updatedAt: Date.now(),
  };
  writeState(stateFile, state);
  return nextRetries;
}
