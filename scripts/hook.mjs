import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { sendDesktopNotification } from "./notify.mjs";
import { buildTurnKey, getRetryCount, getStateFilePath, incrementRetryCount, inspectTranscriptTail } from "./state.mjs";

const DESTRUCTIVE_COMMAND_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f\s+\/(?:\s|$)/i,
  /\brm\s+-[a-z]*f[a-z]*r\s+\/(?:\s|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bshutdown\s+[/-]/i,
  /\bdel\s+\/[a-z]*s[a-z]*\s+\/[a-z]*q[a-z]*\s+[a-z]:\\/i,
  /\bRemove-Item\b.*-Recurse.*-Force.*\b[A-Za-z]:\\(?:Windows|Users)?\s*$/i,
];

function isDestructiveCommand(cmdLine) {
  const text = String(cmdLine || "");
  return DESTRUCTIVE_COMMAND_PATTERNS.some((re) => re.test(text));
}

function isNonRetryableError(errorText, patterns) {
  const text = String(errorText || "");
  if (!text) return false;
  for (const pat of patterns || []) {
    try {
      if (new RegExp(pat, "i").test(text)) return true;
    } catch {
      // ignore invalid custom regex
    }
  }
  return false;
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function handlePreToolUse(payload, config = loadConfig()) {
  const decision = config.preToolDecision || "allow";
  const toolName = String(payload?.toolCall?.name || "").toLowerCase();
  if (toolName !== "run_command" && !toolName.endsWith("_run_command")) {
    return { decision };
  }

  const args = payload?.toolCall?.args || {};
  if (isDestructiveCommand(args.CommandLine)) {
    return {
      decision: "force_ask",
      reason: "Destructive command detected by Anti-Stall Guard; explicit confirmation required.",
    };
  }

  const timeoutSec = Number(config.defaultCommandTimeoutSeconds || 0);
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    return { decision };
  }

  if (args.IsDaemon === true) {
    return { decision };
  }

  const existing = Number(args.NotificationTimeoutSeconds);
  if (Number.isFinite(existing) && existing > 0) {
    return { decision };
  }

  return {
    decision,
    overwrite: {
      NotificationTimeoutSeconds: Math.floor(timeoutSec),
    },
  };
}

export async function handleStop(payload, options = {}) {
  const config = options.config || loadConfig();
  const stateFile = options.stateFile || getStateFilePath();
  const notifier = options.notifier || sendDesktopNotification;
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const sleepFn = options.sleepFn || sleep;

  const reason = String(payload?.terminationReason || "");
  const errorText = String(payload?.error || "");
  const fullyIdle = payload?.fullyIdle !== false;

  // 1. User intentionally canceled -> never retry, never notify.
  if (reason === "USER_CANCELED") {
    return { decision: "allow" };
  }

  const tailInfo = inspectTranscriptTail(payload?.transcriptPath);
  const turnKey = buildTurnKey(payload, tailInfo);
  const taskHint = (tailInfo?.userText || payload?.lastUserInput || "").replace(/\s+/g, " ").trim().slice(0, 60);

  const notify = (title, body) => {
    if (!config.enableDesktopNotification) return;
    notifier(title, body);
  };

  // 2. Auto-recoverable termination reasons (ERROR, MAX_INVOCATIONS)
  const autoContinueSet = new Set(config.autoContinueReasons || ["ERROR", "MAX_INVOCATIONS"]);
  if (autoContinueSet.has(reason)) {
    // Check permanent / quota / auth errors before retrying
    if (reason === "ERROR" && isNonRetryableError(errorText, config.nonRetryableErrorPatterns)) {
      if (config.notifyOn?.unrecoverableError !== false) {
        const snippet = errorText ? errorText.slice(0, 120) : "配额/权限/上下文错误";
        notify("Antigravity 已暂停（需手动处理）", `${snippet}`);
      }
      return { decision: "allow" };
    }

    const maxRetries = Math.max(0, Number(config.maxAutoRetriesPerTurn ?? 2));
    const currentRetries = getRetryCount(turnKey, stateFile);

    if (currentRetries < maxRetries) {
      const attempt = incrementRetryCount(turnKey, reason, stateFile);
      const backoffMs = Math.min(Math.max(0, Number(config.retryBackoffMs ?? 3000)), 8000);
      if (reason === "ERROR" && backoffMs > 0) {
        await sleepFn(backoffMs);
      }

      const continuePrompt =
        reason === "ERROR"
          ? `[Anti-Stall Guard] 上一步因临时异常中断（第 ${attempt}/${maxRetries} 次自动续命）。请先核对已有进展，避免单次输出过大文件或重复执行，接着完成剩余步骤。`
          : `[Anti-Stall Guard] 达到单轮调用步数上限（第 ${attempt}/${maxRetries} 次自动接续）。请紧接当前进度继续完成剩余关键步骤并收尾。`;

      return {
        decision: "continue",
        reason: continuePrompt,
      };
    }

    // Retry budget exhausted -> notify user
    if (config.notifyOn?.retryExhausted !== false) {
      const detail =
        reason === "ERROR"
          ? `自动续命 ${maxRetries} 次仍遇异常${errorText ? `：${errorText.slice(0, 90)}` : ""}`
          : `自动接续 ${maxRetries} 次后仍达步数上限，等你确认继续`;
      notify("Antigravity 已停止，需要你查看", detail);
    }
    return { decision: "allow" };
  }

  // 3. Hard limits (cannot auto-continue)
  if (reason === "MAX_FORCED_INVOCATIONS" || reason === "MAX_TOKEN_BUDGET_EXCEEDED") {
    if (config.notifyOn?.unrecoverableError !== false) {
      const label = reason === "MAX_TOKEN_BUDGET_EXCEEDED" ? "已达 Token 预算上限" : "已达强制续命上限";
      notify("Antigravity 已暂停", `${label}${taskHint ? `｜${taskHint}` : ""}`);
    }
    return { decision: "allow" };
  }

  // 4. Normal completion (NO_TOOL_CALL)
  if (reason === "NO_TOOL_CALL") {
    // Still waiting for background tasks or subagents -> let reactive wakeup work, do NOT interrupt or spam popup.
    if (!fullyIdle) {
      return { decision: "allow" };
    }

    if (config.notifyOn?.longTurnIdle !== false && tailInfo?.createdAtMs) {
      const thresholdSec = Math.max(5, Number(config.notifyOn?.longTurnThresholdSeconds ?? 45));
      const elapsedSec = (nowMs - tailInfo.createdAtMs) / 1000;
      if (elapsedSec >= thresholdSec) {
        const dur = formatDuration(elapsedSec);
        const body = taskHint ? `耗时 ${dur}｜${taskHint}` : `本轮耗时 ${dur}，已停下等待你的下一步指令`;
        notify("Antigravity 已完成并等待回复", body);
      }
    }
    return { decision: "allow" };
  }

  return { decision: "allow" };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const eventArg = process.argv[2] || "";
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const event = eventArg || payload.hookEventName || "";

    let output = {};
    if (event === "PreToolUse") {
      output = handlePreToolUse(payload);
    } else if (event === "Stop") {
      output = await handleStop(payload);
    }

    process.stdout.write(JSON.stringify(output));
  } catch {
    // Never block Antigravity on hook errors
    process.stdout.write(JSON.stringify({ decision: "allow" }));
  }
}

const isDirectRun = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main();
}
