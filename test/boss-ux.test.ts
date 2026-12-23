import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCompactProgressReceipt,
  detectBossIntent,
} from "../src/roles/boss-intents.js";
import { detectChannelContext } from "../src/roles/role-config.js";

test("detectBossIntent handles natural-language executive commands without slashes", () => {
  assert.equal(detectBossIntent("算了").kind, "stop");
  assert.equal(detectBossIntent("看完整版").kind, "show_detail");
  assert.equal(detectBossIntent("有啥排期").kind, "list_schedules");
  assert.equal(detectBossIntent("取消排期").kind, "cancel_schedule");
  assert.equal(detectBossIntent("过了").kind, "approve_latest");
  assert.equal(detectBossIntent("明早9点帮我发这篇").kind, "schedule_request");
  assert.equal(detectBossIntent("有哪些排程").kind, "list_schedules");
  assert.equal(detectBossIntent("取消排程").kind, "cancel_schedule");
  assert.equal(detectBossIntent("發").kind, "approve_latest");
  assert.equal(detectBossIntent("明天早上9點幫我發這篇").kind, "schedule_request");

  const implicitCn = detectBossIntent("帮我搞一篇今天小红书笔记");
  assert.equal(implicitCn.kind, "task");
  if (implicitCn.kind === "task") assert.equal(implicitCn.autoPipeline, true);

  const implicit = detectBossIntent("幫我生一篇今天推特 AI 貼文");
  assert.equal(implicit.kind, "task");
  if (implicit.kind === "task") assert.equal(implicit.autoPipeline, true);

  const single = detectBossIntent("只找今天 AI 熱門話題");
  assert.equal(single.kind, "task");
  if (single.kind === "task") assert.equal(single.autoPipeline, false);
});

test("buildCompactProgressReceipt outputs crisp 1-2 line handoff instead of wall of text", () => {
  const receipt = buildCompactProgressReceipt(
    "熱門話題 選題",
    "### 今日首推\n- **Top 1：Anthropic Opus 5.6 拒答爭議** — 話題熱度最高\n" + "詳細內容".repeat(50),
    '<at user_id="ou_123">文案生成</at>',
    "接手處理",
  );
  assert.ok(receipt.includes("Top 1：Anthropic Opus 5.6 拒答爭議"));
  assert.ok(receipt.includes('<at user_id="ou_123">文案生成</at>'));
  assert.ok(receipt.length < 220);
});

test("detectChannelContext routes Accounting and Legal groups accurately", () => {
  assert.equal(detectChannelContext("會計部門"), "accounting");
  assert.equal(detectChannelContext("法務部門"), "legal");
  assert.equal(detectChannelContext(undefined, "幫我檢查這份 NDA 合約"), "legal");
  assert.equal(detectChannelContext(undefined, "這筆公司支出幫我記帳"), "accounting");
});
