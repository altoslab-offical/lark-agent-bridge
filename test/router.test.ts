import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ApprovalManager } from "../src/approvals.js";
import { ChatQueue } from "../src/chat-queue.js";
import { loadConfig } from "../src/config.js";
import { MessageRouter } from "../src/router.js";
import { SessionStore } from "../src/session-store.js";
import type {
  AgentRunner,
  IncomingMessage,
  RegionBridgeLike,
  StreamingCardHandle,
} from "../src/types.js";

function createMockBridge(botOpenId = "ou_bot") {
  const texts: string[] = [];
  const cards: Array<Record<string, unknown>> = [];
  const streamed: string[] = [];

  const bridge: RegionBridgeLike = {
    region: "lark",
    botOpenId,
    botName: "TestBot",
    sendText: async (_chatId, text) => {
      texts.push(text);
    },
    sendCard: async (_chatId, cardJson) => {
      cards.push(cardJson);
      return "msg_card";
    },
    createStreamingCard: () => {
      const handle: StreamingCardHandle = {
        start: async () => {},
        push: (text) => streamed.push(text),
        finish: async (finalText) => {
          streamed.push(`[FINAL] ${finalText}`);
        },
      };
      return handle;
    },
    downloadAttachments: async () => [],
  };

  return { bridge, texts, cards, streamed };
}

function makeMsg(text: string, overrides?: Partial<IncomingMessage>): IncomingMessage {
  return {
    region: "lark",
    messageId: `msg_${Math.random().toString(36).slice(2, 8)}`,
    chatId: "oc_test",
    chatType: "p2p",
    senderOpenId: "ou_alice",
    messageType: "text",
    rawContent: JSON.stringify({ text }),
    mentions: [],
    ...overrides,
  };
}

test("MessageRouter: bootstrap /whoami, engine switch, /dual, /cwd boundary, and group mention gate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-router-"));
  const subDir = path.join(root, "proj-a");
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-out-"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(subDir, { recursive: true });
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const cfg = loadConfig({
    LARK_APP_ID: "cli_test",
    LARK_APP_SECRET: "sec_test",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENAI_API_KEY: "sk-openai-test",
    DEFAULT_WORK_DIR: root,
    ALLOWED_WORK_DIRS: root,
    ALLOW_OPEN_IDS: "ou_alice",
    GROUP_REQUIRE_MENTION: "true",
    DATA_DIR: dataDir,
  });

  const sessionStore = new SessionStore(dataDir);
  const queue = new ChatQueue();
  const approvals = new ApprovalManager();
  const runLog: string[] = [];

  const claudeRunner: AgentRunner = {
    run: async (ctx) => {
      runLog.push(`claude:${ctx.session.claudeSessionId ?? "new"}:${ctx.prompt}`);
      ctx.onUpdate("Claude output");
      return { text: "Claude output", sessionId: "cls_1" };
    },
  };
  const codexRunner: AgentRunner = {
    run: async (ctx) => {
      runLog.push(
        `codex:${ctx.session.codexThreadId ?? "new"}:${ctx.approvalMode}:${ctx.prompt}`,
      );
      ctx.onUpdate("Codex output");
      return { text: "Codex output", sessionId: "thr_1" };
    },
  };

  const router = new MessageRouter({
    config: cfg,
    sessionStore,
    queue,
    approvals,
    claudeRunner,
    codexRunner,
  });

  const mock = createMockBridge();

  // Unauthorized user can still run /whoami
  await router.handleIncoming(
    makeMsg("/whoami", { senderOpenId: "ou_stranger" }),
    mock.bridge,
  );
  assert.match(mock.texts.at(-1) ?? "", /open_id \/ staff_id：ou_stranger/);

  // Unauthorized user blocked from prompts
  await router.handleIncoming(
    makeMsg("hello", { senderOpenId: "ou_stranger" }),
    mock.bridge,
  );
  assert.match(mock.texts.at(-1) ?? "", /授權名單/);
  assert.equal(runLog.length, 0);

  // Group message without mention ignored
  await router.handleIncoming(
    makeMsg("group chatter", { chatType: "group", mentions: [] }),
    mock.bridge,
  );
  assert.equal(runLog.length, 0);

  // Normal prompt runs Claude and saves session id
  await router.handleIncoming(makeMsg("first task"), mock.bridge);
  assert.equal(runLog[0], "claude:new:first task");

  // Switch to Codex and run
  await router.handleIncoming(makeMsg("/codex"), mock.bridge);
  await router.handleIncoming(makeMsg("second task"), mock.bridge);
  assert.match(runLog[1]!, /^codex:new:/);

  // /dual runs Claude (resuming cls_1) then Codex readonly (resuming thr_1)
  await router.handleIncoming(makeMsg("/dual ship feature"), mock.bridge);
  assert.equal(runLog[2], "claude:cls_1:ship feature");
  assert.match(runLog[3]!, /^codex:thr_1:readonly:/);

  // /cwd outside allowed root rejected
  await router.handleIncoming(makeMsg(`/cwd ${outsideDir}`), mock.bridge);
  assert.match(mock.texts.at(-1) ?? "", /超出允許範圍/);

  // /cwd inside allowed root succeeds and resets session IDs
  await router.handleIncoming(makeMsg(`/cwd ${subDir}`), mock.bridge);
  const updated = sessionStore.get("lark:oc_test");
  assert.equal(updated?.cwd, fs.realpathSync(subDir));
  assert.equal(updated?.claudeSessionId, undefined);
  assert.equal(updated?.codexThreadId, undefined);
});

test("ApprovalManager: only the requesting operator can resolve an approval", async () => {
  const manager = new ApprovalManager();
  const { requestId, promise } = manager.requestApproval({
    expectedOpenId: "ou_alice",
    chatKey: "lark:oc_test",
    timeoutMs: 5000,
  });

  const denied = manager.resolveAction({
    requestId,
    operatorOpenId: "ou_bob",
    approved: true,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.code, "UNAUTHORIZED");
  }

  const allowed = manager.resolveAction({
    requestId,
    operatorOpenId: "ou_alice",
    approved: true,
  });
  assert.equal(allowed.ok, true);
  assert.deepEqual(await promise, {
    approved: true,
    decidedBy: "ou_alice",
    reason: "使用者已允許",
  });
});

test("MessageRouter: split pinned Claude & Codex bots keep separate sessions and reject cross-switching", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-split-"));
  const dataDir = path.join(root, "data");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cfg = loadConfig({
    LARK_CLAUDE_APP_ID: "cli_claude",
    LARK_CLAUDE_APP_SECRET: "sec_claude",
    LARK_CODEX_APP_ID: "cli_codex",
    LARK_CODEX_APP_SECRET: "sec_codex",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENAI_API_KEY: "sk-oa-test",
    DEFAULT_WORK_DIR: root,
    ALLOWED_WORK_DIRS: root,
    ALLOW_OPEN_IDS: "ou_alice",
    DATA_DIR: dataDir,
  });

  assert.equal(cfg.larkBots.length, 2);
  assert.equal(cfg.larkBots[0]?.pinnedAgent, "claude");
  assert.equal(cfg.larkBots[1]?.pinnedAgent, "codex");

  const sessionStore = new SessionStore(dataDir);
  const queue = new ChatQueue();
  const approvals = new ApprovalManager();
  const calls: string[] = [];

  const router = new MessageRouter({
    config: cfg,
    sessionStore,
    queue,
    approvals,
    claudeRunner: {
      run: async (ctx) => {
        calls.push(`claude:${ctx.session.key}:${ctx.prompt}`);
        return { text: "from-claude", sessionId: "cls_split" };
      },
    },
    codexRunner: {
      run: async (ctx) => {
        calls.push(`codex:${ctx.session.key}:${ctx.prompt}`);
        return { text: "from-codex", sessionId: "thr_split" };
      },
    },
  });

  const claudeMock = createMockBridge("ou_claude_bot");
  const claudeBridge: RegionBridgeLike = {
    ...claudeMock.bridge,
    botProfileId: "lark:claude",
    pinnedAgent: "claude",
  };
  const codexMock = createMockBridge("ou_codex_bot");
  const codexBridge: RegionBridgeLike = {
    ...codexMock.bridge,
    botProfileId: "lark:codex",
    pinnedAgent: "codex",
  };

  await router.handleIncoming(
    makeMsg("hello claude", { chatId: "oc_shared", senderOpenId: "ou_alice" }),
    claudeBridge,
  );
  await router.handleIncoming(
    makeMsg("hello codex", { chatId: "oc_shared", senderOpenId: "ou_alice" }),
    codexBridge,
  );

  assert.equal(calls[0], "claude:lark:claude:oc_shared:hello claude");
  assert.equal(calls[1], "codex:lark:codex:oc_shared:hello codex");

  // Cross-switch on pinned bot replies politely without switching
  await router.handleIncoming(
    makeMsg("/codex", { chatId: "oc_shared", senderOpenId: "ou_alice" }),
    claudeBridge,
  );
  assert.match(claudeMock.texts.at(-1) ?? "", /@Codex Bot/);

  await router.handleIncoming(
    makeMsg("/claude", { chatId: "oc_shared", senderOpenId: "ou_alice" }),
    codexBridge,
  );
  assert.match(codexMock.texts.at(-1) ?? "", /@Claude Bot/);
});

test("MessageRouter: /allow and /deny text fallback resolves pending approval for requester only", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lark-bridge-allow-"));
  const dataDir = path.join(root, "data");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cfg = loadConfig({
    DINGTALK_CLIENT_ID: "dt_key",
    DINGTALK_CLIENT_SECRET: "dt_sec",
    ANTHROPIC_API_KEY: "sk-ant-test",
    DEFAULT_WORK_DIR: root,
    ALLOWED_WORK_DIRS: root,
    ALLOW_OPEN_IDS: "ou_alice,ou_bob",
    DATA_DIR: dataDir,
  });

  const sessionStore = new SessionStore(dataDir);
  const queue = new ChatQueue();
  const approvals = new ApprovalManager();
  let decisionObserved = false;

  const claudeRunner: AgentRunner = {
    run: async (ctx) => {
      const dec = await ctx.requestApproval?.({
        toolName: "Bash",
        input: { command: "npm test" },
        summary: "執行指令：`npm test`",
        signal: ctx.signal,
      });
      decisionObserved = Boolean(dec?.approved);
      return { text: dec?.approved ? "ALLOWED" : "DENIED" };
    },
  };
  const codexRunner: AgentRunner = {
    run: async () => ({ text: "unused" }),
  };

  const router = new MessageRouter({
    config: cfg,
    sessionStore,
    queue,
    approvals,
    claudeRunner,
    codexRunner,
  });

  const mock = createMockBridge();
  const dtBridge: RegionBridgeLike = {
    ...mock.bridge,
    region: "dingtalk",
    supportsInteractiveCards: false,
  };

  const runPromise = router.handleIncoming(
    makeMsg("run tests", {
      region: "dingtalk",
      chatId: "cid_dt",
      senderOpenId: "ou_alice",
      normalizedText: "run tests",
    }),
    dtBridge,
  );

  // Wait until text approval prompt has been sent
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(mock.texts.some((txt) => txt.includes("/allow")));

  // Bob cannot approve Alice's request
  await router.handleIncoming(
    makeMsg("/allow", {
      region: "dingtalk",
      chatId: "cid_dt",
      senderOpenId: "ou_bob",
      normalizedText: "/allow",
    }),
    dtBridge,
  );
  assert.match(mock.texts.at(-1) ?? "", /本人/);
  assert.equal(decisionObserved, false);

  // Alice approves via /allow
  await router.handleIncoming(
    makeMsg("/allow", {
      region: "dingtalk",
      chatId: "cid_dt",
      senderOpenId: "ou_alice",
      normalizedText: "/allow",
    }),
    dtBridge,
  );
  await runPromise;

  assert.equal(decisionObserved, true);
  assert.ok(mock.streamed.some((s) => s.includes("ALLOWED")));
});
