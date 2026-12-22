import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSanitizedAgentEnv, loadConfig } from "../src/config.js";
import {
  checkUserAccess,
  isDestructiveBashCommand,
  resolveAllowedWorkDir,
} from "../src/security.js";

test("checkUserAccess: empty allowlist blocks commands/prompts except /whoami", () => {
  const cfg = { allowOpenIds: new Set<string>(), allowAllUsers: false };

  assert.equal(checkUserAccess("ou_abc", "whoami", cfg).allowed, true);
  assert.equal(checkUserAccess("ou_abc", "claude", cfg).allowed, false);
  assert.equal(checkUserAccess("ou_abc", null, cfg).allowed, false);
  assert.match(checkUserAccess("ou_abc", null, cfg).reason ?? "", /\/whoami/);
});

test("checkUserAccess: configured allowlist permits only listed open_ids", () => {
  const cfg = { allowOpenIds: new Set(["ou_alice"]), allowAllUsers: false };

  assert.equal(checkUserAccess("ou_alice", null, cfg).allowed, true);
  assert.equal(checkUserAccess("ou_bob", null, cfg).allowed, false);
  assert.equal(checkUserAccess("ou_bob", "whoami", cfg).allowed, true);
});

test("checkUserAccess: allowAllUsers permits anyone", () => {
  const cfg = { allowOpenIds: new Set<string>(), allowAllUsers: true };
  assert.equal(checkUserAccess("ou_anyone", null, cfg).allowed, true);
});

test("resolveAllowedWorkDir: prevents traversal, sibling prefix trap, and symlink escape", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-sec-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const allowedRoot = path.join(base, "work");
  const nestedDir = path.join(allowedRoot, "app");
  const siblingPrefixDir = path.join(base, "work2");
  const outsideDir = path.join(base, "secret");
  const escapeLink = path.join(allowedRoot, "link-out");

  fs.mkdirSync(nestedDir, { recursive: true });
  fs.mkdirSync(siblingPrefixDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.symlinkSync(outsideDir, escapeLink, "dir");

  const realRoot = fs.realpathSync(allowedRoot);
  const realNested = fs.realpathSync(nestedDir);

  const okRoot = resolveAllowedWorkDir(allowedRoot, allowedRoot, [allowedRoot]);
  assert.deepEqual(okRoot, { ok: true, resolvedPath: realRoot });

  const okNested = resolveAllowedWorkDir("./app", allowedRoot, [allowedRoot]);
  assert.deepEqual(okNested, { ok: true, resolvedPath: realNested });

  const badTraversal = resolveAllowedWorkDir("../secret", allowedRoot, [
    allowedRoot,
  ]);
  assert.equal(badTraversal.ok, false);

  const badSiblingPrefix = resolveAllowedWorkDir(siblingPrefixDir, allowedRoot, [
    allowedRoot,
  ]);
  assert.equal(badSiblingPrefix.ok, false);

  const badSymlink = resolveAllowedWorkDir(escapeLink, allowedRoot, [
    allowedRoot,
  ]);
  assert.equal(badSymlink.ok, false);

  const badMissing = resolveAllowedWorkDir(
    path.join(allowedRoot, "nope"),
    allowedRoot,
    [allowedRoot],
  );
  assert.equal(badMissing.ok, false);
});

test("isDestructiveBashCommand: catches dangerous commands and allows normal builds", () => {
  assert.equal(isDestructiveBashCommand("rm -rf /"), true);
  assert.equal(isDestructiveBashCommand("rm -fr ~"), true);
  assert.equal(isDestructiveBashCommand("rm -r -f $HOME"), true);
  assert.equal(isDestructiveBashCommand("diskutil eraseDisk APFS Test disk2"), true);
  assert.equal(isDestructiveBashCommand("dd if=/dev/zero of=/dev/disk0"), true);
  assert.equal(isDestructiveBashCommand("mkfs.ext4 /dev/sda1"), true);

  assert.equal(isDestructiveBashCommand("rm -rf ./dist"), false);
  assert.equal(isDestructiveBashCommand("npm run build && npm test"), false);
  assert.equal(isDestructiveBashCommand("git status"), false);
});

test("buildSanitizedAgentEnv: strips Lark/Feishu secrets and cross-provider keys", () => {
  const hostEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/test",
    FEISHU_APP_SECRET: "feishu-secret",
    LARK_APP_SECRET: "lark-secret",
    DINGTALK_CLIENT_ID: "dt-id",
    DINGTALK_CLIENT_SECRET: "dt-secret",
    ANTHROPIC_API_KEY: "sk-ant-123",
    OPENAI_API_KEY: "sk-openai-456",
  };
  const cfg = loadConfig(hostEnv);

  assert.equal(cfg.dingtalk?.clientId, "dt-id");
  assert.equal(cfg.dingtalk?.robotCode, "dt-id");

  const claudeEnv = buildSanitizedAgentEnv("claude", cfg, hostEnv);
  assert.equal(claudeEnv.ANTHROPIC_API_KEY, "sk-ant-123");
  assert.equal(claudeEnv.OPENAI_API_KEY, undefined);
  assert.equal(claudeEnv.FEISHU_APP_SECRET, undefined);
  assert.equal(claudeEnv.LARK_APP_SECRET, undefined);
  assert.equal(claudeEnv.DINGTALK_CLIENT_ID, undefined);
  assert.equal(claudeEnv.DINGTALK_CLIENT_SECRET, undefined);

  const codexEnv = buildSanitizedAgentEnv("codex", cfg, hostEnv);
  assert.equal(codexEnv.OPENAI_API_KEY, "sk-openai-456");
  assert.equal(codexEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(codexEnv.FEISHU_APP_SECRET, undefined);
  assert.equal(codexEnv.LARK_APP_SECRET, undefined);
  assert.equal(codexEnv.DINGTALK_CLIENT_ID, undefined);
  assert.equal(codexEnv.DINGTALK_CLIENT_SECRET, undefined);
});
