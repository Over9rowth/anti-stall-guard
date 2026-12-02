import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { handlePreToolUse, handleStop } from "../scripts/hook.mjs";
import { loadConfig } from "../scripts/config.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "anti-stall-guard-test-"));
}

function writeTranscript(dir, lines) {
  const p = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
  return p;
}

test("PreToolUse injects 90s NotificationTimeoutSeconds when missing on normal run_command", () => {
  const cfg = loadConfig();
  const out = handlePreToolUse(
    {
      toolCall: {
        name: "run_command",
        args: { CommandLine: "npm test", WaitMsBeforeAsync: 5000 },
      },
    },
    cfg,
  );
  assert.deepEqual(out, {
    decision: "allow",
    overwrite: { NotificationTimeoutSeconds: 90 },
  });
});

test("PreToolUse skips overwrite on IsDaemon=true commands while still returning decision", () => {
  const cfg = loadConfig();
  const out = handlePreToolUse(
    {
      toolCall: {
        name: "run_command",
        args: { CommandLine: "npm run dev", IsDaemon: true },
      },
    },
    cfg,
  );
  assert.deepEqual(out, { decision: "allow" });
});

test("PreToolUse preserves existing NotificationTimeoutSeconds while still returning decision", () => {
  const cfg = loadConfig();
  const out = handlePreToolUse(
    {
      toolCall: {
        name: "run_command",
        args: { CommandLine: "npm test", NotificationTimeoutSeconds: 180 },
      },
    },
    cfg,
  );
  assert.deepEqual(out, { decision: "allow" });
});

test("PreToolUse forces confirmation on destructive commands", () => {
  const cfg = loadConfig();
  const out = handlePreToolUse(
    {
      toolCall: {
        name: "run_command",
        args: { CommandLine: "rm -rf /" },
      },
    },
    cfg,
  );
  assert.equal(out.decision, "force_ask");
  assert.equal(out.overwrite, undefined);
});

test("Stop retries transient ERROR up to maxAutoRetriesPerTurn=2, then notifies and allows stop", async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, "state.json");
  const transcriptPath = writeTranscript(dir, [
    { step_index: 10, type: "USER_INPUT", created_at: "2026-12-02T09:00:00Z", content: "<USER_REQUEST>\nBuild app\n</USER_REQUEST>" },
  ]);
  const notifications = [];
  const cfg = loadConfig();
  const opts = {
    config: cfg,
    stateFile,
    sleepFn: async () => {},
    notifier: (title, body) => notifications.push({ title, body }),
  };

  const payload = {
    conversationId: "conv-1",
    transcriptPath,
    terminationReason: "ERROR",
    error: "upstream stream interrupted",
    fullyIdle: true,
  };

  const r1 = await handleStop(payload, opts);
  assert.equal(r1.decision, "continue");
  assert.match(r1.reason, /1\/2/);
  assert.equal(notifications.length, 0);

  const r2 = await handleStop(payload, opts);
  assert.equal(r2.decision, "continue");
  assert.match(r2.reason, /2\/2/);
  assert.equal(notifications.length, 0);

  const r3 = await handleStop(payload, opts);
  assert.equal(r3.decision, "allow");
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].body, /2/);
});

test("Stop never retries quota/429 errors and notifies immediately", async () => {
  const dir = makeTempDir();
  const stateFile = path.join(dir, "state.json");
  const notifications = [];
  const r = await handleStop(
    {
      conversationId: "conv-quota",
      terminationReason: "ERROR",
      error: "HTTP 429 RESOURCE_EXHAUSTED: quota exceeded",
      fullyIdle: true,
    },
    {
      config: loadConfig(),
      stateFile,
      sleepFn: async () => {},
      notifier: (title, body) => notifications.push({ title, body }),
    },
  );
  assert.equal(r.decision, "allow");
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /暂停/);
});

test("Stop never retries or notifies on USER_CANCELED", async () => {
  const notifications = [];
  const r = await handleStop(
    {
      conversationId: "conv-cancel",
      terminationReason: "USER_CANCELED",
      fullyIdle: true,
    },
    {
      config: loadConfig(),
      sleepFn: async () => {},
      notifier: (title, body) => notifications.push({ title, body }),
    },
  );
  assert.equal(r.decision, "allow");
  assert.equal(notifications.length, 0);
});

test("Stop stays silent and allows stop when NO_TOOL_CALL and fullyIdle=false (waiting for background task)", async () => {
  const dir = makeTempDir();
  const transcriptPath = writeTranscript(dir, [
    { step_index: 5, type: "USER_INPUT", created_at: "2026-12-02T09:00:00Z", content: "<USER_REQUEST>\nRun long job\n</USER_REQUEST>" },
  ]);
  const notifications = [];
  const r = await handleStop(
    {
      conversationId: "conv-bg",
      transcriptPath,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: false,
    },
    {
      config: loadConfig(),
      nowMs: Date.parse("2026-12-02T09:05:00Z"),
      notifier: (title, body) => notifications.push({ title, body }),
    },
  );
  assert.equal(r.decision, "allow");
  assert.equal(notifications.length, 0);
});

test("Stop notifies on long NO_TOOL_CALL turn (>=45s) and stays silent on short turns (<45s)", async () => {
  const dir = makeTempDir();
  const transcriptPath = writeTranscript(dir, [
    { step_index: 2, type: "USER_INPUT", created_at: "2026-12-02T09:00:00Z", content: "<USER_REQUEST>\nRefactor module\n</USER_REQUEST>" },
  ]);
  const notifications = [];
  const basePayload = {
    conversationId: "conv-idle",
    transcriptPath,
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  };

  // Short turn: 12s -> no popup
  const rShort = await handleStop(basePayload, {
    config: loadConfig(),
    nowMs: Date.parse("2026-12-02T09:00:12Z"),
    notifier: (title, body) => notifications.push({ title, body }),
  });
  assert.equal(rShort.decision, "allow");
  assert.equal(notifications.length, 0);

  // Long turn: 125s -> popup!
  const rLong = await handleStop(basePayload, {
    config: loadConfig(),
    nowMs: Date.parse("2026-12-02T09:02:05Z"),
    notifier: (title, body) => notifications.push({ title, body }),
  });
  assert.equal(rLong.decision, "allow");
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].body, /2m 5s/);
});

test("CLI stdin/stdout roundtrip for PreToolUse works cleanly", () => {
  const hookScript = path.resolve("scripts/hook.mjs");
  const res = spawnSync(process.execPath, [hookScript, "PreToolUse"], {
    input: JSON.stringify({
      toolCall: { name: "run_command", args: { CommandLine: "echo hi" } },
    }),
    encoding: "utf8",
  });
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout);
  assert.deepEqual(parsed, {
    decision: "allow",
    overwrite: { NotificationTimeoutSeconds: 90 },
  });
});
