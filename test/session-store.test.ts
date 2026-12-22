import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SessionStore } from "../src/session-store.js";

test("SessionStore: persists sessions across reloads and resets ids", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store1 = new SessionStore(dir);
  const s = store1.getOrCreate("lark", "oc_1", {
    agent: "claude",
    cwd: "/tmp/work",
    approvalMode: "card",
  });
  store1.update(s.key, {
    agent: "codex",
    claudeSessionId: "cls_123",
    codexThreadId: "thr_456",
  });

  const store2 = new SessionStore(dir);
  const loaded = store2.get(s.key);
  assert.ok(loaded);
  assert.equal(loaded.agent, "codex");
  assert.equal(loaded.claudeSessionId, "cls_123");
  assert.equal(loaded.codexThreadId, "thr_456");

  store2.resetSessions(s.key);
  const store3 = new SessionStore(dir);
  const reset = store3.get(s.key);
  assert.equal(reset?.claudeSessionId, undefined);
  assert.equal(reset?.codexThreadId, undefined);
});

test("SessionStore: backs up corrupt json file instead of crashing", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-corrupt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, "sessions.json"), "{invalid json", "utf8");
  const store = new SessionStore(dir);
  assert.equal(store.get("lark:oc_1"), undefined);

  const files = fs.readdirSync(dir);
  assert.ok(files.some((f) => f.startsWith("sessions.corrupt.")));
});
