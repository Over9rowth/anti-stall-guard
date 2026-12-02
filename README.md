# Anti-Stall Guard for Antigravity

[简体中文](./README.zh-CN.md)

A lightweight, zero-dependency Antigravity plugin that prevents silent agent stalls without adding extra LLM quota overhead or bloating your context window.

## What Problems Does It Solve?

1. **Hung background commands with no watchdog (`PreToolUse`)**
   - Automatically injects `NotificationTimeoutSeconds: 90` into non-daemon `run_command` tool calls whenever the model forgets to set one.
   - If a shell script hangs, Antigravity wakes the agent up after 90s so it can inspect logs, cancel the hung task, and recover instead of waiting forever.
   - Skips `IsDaemon: true` processes, preserves any explicitly set timeout, and never auto-allows destructive commands.

2. **Silent mid-turn drops & invocation limits (`Stop`)**
   - When the agent loop exits unexpectedly with `ERROR` (e.g., transient network/proxy glitch, stream drop) or `MAX_INVOCATIONS`, waits 3 seconds and automatically re-enters the loop — strictly capped at **2 retries per user turn**.
   - **Never retries** `USER_CANCELED`, quota / `429` / rate-limit / auth / context-length errors, or normal `NO_TOOL_CALL` turns.
   - Respects `fullyIdle: false` (never interrupts legitimate background-task / subagent waiting).

3. **Bottom-right desktop popup notifications (`Stop`)**
   - Fires a non-blocking OS-native desktop toast (Windows 10/11 WinRT Toast with NotifyIcon fallback, macOS `osascript`, Linux `notify-send`) when:
     - An unrecoverable error occurs (e.g. quota / auth / token limit),
     - Auto-retries are exhausted, or
     - A long turn (>= 45s) finishes and is waiting for your input.
   - Short turns (< 45s) stay silent.

## Quota & Context Cost

- **Context overhead**: ~100 tokens total (`rules/AGENTS.md` is 3 lines; no MCP server, no extra tool schemas).
- **Normal turn quota overhead**: **0 extra LLM calls** — both hooks are local Node.js scripts exiting in <50ms.
- **Retry protection**: Strictly capped at 2 retries per user turn, and immediately skips quota/429/auth errors.

## Quick Install

Requires **Node.js 18+** (uses built-in modules only; no `npm install` needed).

```bash
git clone https://github.com/Over9rowth/anti-stall-guard.git
cd anti-stall-guard
node scripts/install.mjs
```

This installs the plugin into `~/.gemini/config/plugins/anti-stall-guard`. Open a new Antigravity conversation to activate it.

## Configuration

Edit `config.json` in the plugin folder (or create a persistent override at `$PLUGIN_DATA/config.json`):

```json
{
  "defaultCommandTimeoutSeconds": 90,
  "preToolDecision": "allow",
  "maxAutoRetriesPerTurn": 2,
  "retryBackoffMs": 3000,
  "enableDesktopNotification": true,
  "notifyOn": {
    "unrecoverableError": true,
    "retryExhausted": true,
    "longTurnIdle": true,
    "longTurnThresholdSeconds": 45
  }
}
```

- Set `"preToolDecision": "ask"` if you prefer manual approval prompts when timeout injection rewrites `run_command` arguments.
- Set `"enableDesktopNotification": false` (or env `ANTI_STALL_NOTIFY=0`) to mute desktop popups.

## Tests

```bash
node --test test/hook.test.mjs
```

## License

MIT
