import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  formatLarkMention,
  HandoffOrchestrator,
  parseDirective,
} from "../src/roles/handoff-bus.js";
import {
  detectChannelContext,
  getTwitterRoleDefinitions,
  inferInitialRole,
  loadRolePlaybook,
} from "../src/roles/role-config.js";
import { ScheduleStore } from "../src/roles/scheduler.js";
import { parseImageSpecJson } from "../src/roles/tools/image-gen.js";
import type { HandoffJobContext, RoleExecutionResult } from "../src/roles/types.js";

test("parseDirective handles HANDOFF, VERDICT:PASS, and VERDICT:REVISE", () => {
  const h = parseDirective(
    "今日選題如下。\n[[HANDOFF:copywriter|請用 Top 1 寫推文]]",
  );
  assert.equal(h.directive.kind, "handoff");
  assert.equal(h.directive.targetRole, "copywriter");
  assert.equal(h.directive.instruction, "請用 Top 1 寫推文");
  assert.equal(h.cleanText, "今日選題如下。");

  const p = parseDirective("審查通過！\n[[VERDICT:PASS]]");
  assert.equal(p.directive.kind, "pass");
  assert.equal(p.cleanText, "審查通過！");

  const r = parseDirective(
    "Hook 太軟。\n[[VERDICT:REVISE:copywriter|請重寫開頭並刪除套話]]",
    { isQa: true },
  );
  assert.equal(r.directive.kind, "revise");
  assert.equal(r.directive.targetRole, "copywriter");
  assert.equal(r.directive.instruction, "請重寫開頭並刪除套話");
  assert.equal(r.cleanText, "Hook 太軟。");

  // Fail-closed directive guards
  const blocked = parseDirective("有硬伤\n[[VERDICT:BLOCKED|缺少来源]]", { isQa: true });
  assert.equal(blocked.directive.kind, "blocked");
  assert.equal(blocked.directive.instruction, "缺少来源");

  const qaNoVerdict = parseDirective("风险未消除，禁止批准", { isQa: true });
  assert.equal(qaNoVerdict.directive.kind, "blocked");

  const nonQaRevise = parseDirective("[[VERDICT:REVISE:accountant|重做]]", { isQa: false });
  assert.equal(nonQaRevise.directive.kind, "blocked");

  const unknownTarget = parseDirective("[[VERDICT:REVISE:ghost-bot|重做]]", { isQa: true });
  assert.equal(unknownTarget.directive.kind, "blocked");
});

test("ROLE_REGISTRY enforces handoff allowlist and disables humanize on R2/QA roles", async () => {
  const { canRoleHandoffTo, isRoleHumanizeEnabled, ROLE_KEYS, ROLE_REGISTRY } = await import(
    "../src/roles/registry.js"
  );
  assert.equal(ROLE_KEYS.length >= 9, true);
  assert.equal(canRoleHandoffTo("copywriter", "visual-designer"), true);
  assert.equal(canRoleHandoffTo("copywriter", "accountant"), false);
  assert.equal(canRoleHandoffTo("accountant", "copywriter"), false);
  assert.equal(isRoleHumanizeEnabled("accountant"), false);
  assert.equal(isRoleHumanizeEnabled("legal-counsel"), false);
  assert.equal(isRoleHumanizeEnabled("qa-director"), false);
  assert.equal(isRoleHumanizeEnabled("copywriter"), true);
  assert.equal(ROLE_REGISTRY["qa-director"].isQa, true);
});

test("formatLarkMention emits real Lark <at> when open_id exists", () => {
  assert.equal(
    formatLarkMention("文案生成", "ou_123abc"),
    '<at user_id="ou_123abc">文案生成</at>',
  );
  assert.equal(formatLarkMention("文案生成", undefined), "@文案生成");
});

test("inferInitialRole routes boss intents accurately", () => {
  assert.equal(inferInitialRole("幫我回這則負評留言"), "auto-reply");
  assert.equal(inferInitialRole("幫我生圖一張 16:9 封面"), "visual-designer");
  assert.equal(inferInitialRole("幫我寫推文 Thread"), "copywriter");
  assert.equal(inferInitialRole("幫我審查這篇文案"), "qa-director");
  assert.equal(inferInitialRole("找今天 24 小時熱門話題"), "topic-scout");
});

test("parseImageSpecJson validates safe dimensions and falls back cleanly", () => {
  const ok = parseImageSpecJson(
    '```json\n{"prompt":"Minimalist editorial tech cover with crisp geometric forms","size":"1024x1024","quality":"high","altText":"Tech cover"}\n```',
    "fallback",
  );
  assert.equal(ok.size, "1024x1024");
  assert.equal(ok.quality, "high");
  assert.equal(ok.altText, "Tech cover");

  const fb = parseImageSpecJson("not json", "safe fallback prompt");
  assert.equal(fb.prompt, "safe fallback prompt");
  assert.equal(fb.size, "1536x1024");
});

test("HandoffOrchestrator executes QA revise loop and caps retries", async () => {
  const roles = getTwitterRoleDefinitions();
  const seen: string[] = [];
  const published: string[] = [];
  let qaCount = 0;

  const job: HandoffJobContext = {
    jobId: "test-job",
    region: "lark",
    chatId: "oc_test",
    originSenderOpenId: "ou_boss",
    bossBrief: "一條龍產出",
    hopsUsed: 0,
    maxHops: 8,
    qaRetriesUsed: 0,
    maxQaRetries: 1,
    history: [],
    lastArtifactText: "",
  };

  const orchestrator = new HandoffOrchestrator({
    roles,
    getOpenId: (k) => (k === "copywriter" ? "ou_copy123" : undefined),
    executeRole: async (role) => {
      seen.push(role.key);
      if (role.key === "qa-director") {
        qaCount += 1;
        if (qaCount === 1) {
          const res: RoleExecutionResult = {
            roleKey: role.key,
            modelUsed: role.model,
            text: "需修改",
            cleanText: "需修改",
            sources: [],
            durationMs: 10,
            directive: {
              kind: "revise",
              targetRole: "copywriter",
              instruction: "把 Hook 寫得更銳利",
            },
          };
          return res;
        }
        return {
          roleKey: role.key,
          modelUsed: role.model,
          text: "通過",
          cleanText: "通過",
          sources: [],
          durationMs: 10,
          directive: { kind: "pass" },
        };
      }
      if (role.key === "copywriter") {
        return {
          roleKey: role.key,
          modelUsed: role.model,
          text: "文案完成",
          cleanText: "文案完成",
          sources: [],
          durationMs: 10,
          directive: {
            kind: "handoff",
            targetRole: "qa-director",
            instruction: "請複審",
          },
        };
      }
      return {
        roleKey: role.key,
        modelUsed: role.model,
        text: "done",
        cleanText: "done",
        sources: [],
        durationMs: 10,
        directive: { kind: "pass" },
      };
    },
    publishRoleMessage: async (_role, _result, visibleText) => {
      published.push(visibleText);
    },
  });

  await orchestrator.runChain({
    job,
    startRole: "copywriter",
    initialPrompt: "寫一篇",
    autoPipeline: true,
  });

  assert.deepEqual(seen, ["copywriter", "qa-director", "copywriter", "qa-director"]);
  assert.equal(job.qaRetriesUsed, 1);
  assert.ok(published[1].includes('<at user_id="ou_copy123">文案生成</at>'));
  assert.equal(published[3], "通過");
});

test("detectChannelContext and loadRolePlaybook adapt per Lark group", () => {
  assert.equal(detectChannelContext("海外資訊蒐集"), "overseas");
  assert.equal(detectChannelContext("thread 經營"), "threads");
  assert.equal(detectChannelContext("小紅書經營"), "xhs");
  assert.equal(detectChannelContext("Youtube 自動經營"), "youtube");
  assert.equal(detectChannelContext("推特 經營"), "twitter");

  const roles = getTwitterRoleDefinitions();
  const xhsPoster = loadRolePlaybook(roles["visual-designer"], "xhs");
  assert.equal(xhsPoster.preferredImageSize, "1024x1536");
  assert.ok(xhsPoster.systemPrompt.includes("中国老板贴身小秘书"));

  const patrol = loadRolePlaybook(roles["patrol-humor"], "threads");
  assert.ok(patrol.systemPrompt.includes("海巡幽默"));
  assert.equal(inferInitialRole("幫我海巡這則幽默貼文"), "patrol-humor");
  assert.equal(inferInitialRole("幫我寫 YouTube 腳本與分鏡"), "youtube-script");
});

test("ScheduleStore persists posts and returns due items cleanly", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-sched-"));
  const store = new ScheduleStore(tmpDir);
  const past = new Date(Date.now() - 5_000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();

  const p1 = store.add({
    platform: "threads",
    chatId: "oc_1",
    title: "Due Post",
    body: "Ready",
    publishAtIso: past,
    createdBy: "ou_boss",
  });
  store.add({
    platform: "xhs",
    chatId: "oc_2",
    title: "Future Post",
    body: "Later",
    publishAtIso: future,
    createdBy: "ou_boss",
  });

  assert.equal(store.getDue().length, 1);
  assert.equal(store.getDue()[0].id, p1.id);

  store.markStatus(p1.id, "notified");
  const reloaded = new ScheduleStore(tmpDir);
  assert.equal(reloaded.getDue().length, 0);
  assert.equal(reloaded.list("threads")[0].status, "notified");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
