# Anti-Stall Guard

- For non-daemon `run_command` calls that may run >10s, pass `NotificationTimeoutSeconds` (90s is auto-injected by `PreToolUse` as a fallback).
- Split large file writes (>300 lines) into smaller chunks/files to avoid single-response timeout errors.
- Use `invoke_subagent` (not cross-conversation `send_message` to an idle top-level chat) when you expect automatic reactive wakeup on completion.
