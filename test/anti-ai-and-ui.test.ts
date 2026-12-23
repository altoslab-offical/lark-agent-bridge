import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { detectAiSlop } from "../src/roles/anti-ai-lint.js";
import {
  buildLarkSchema2Card,
  getDefaultRoleButtons,
} from "../src/roles/card-renderer.js";
import { ChatContextMemory } from "../src/roles/chat-memory.js";

test("detectAiSlop catches classic Chinese & English AI clichés and passes human executive prose", () => {
  const sloppy = detectAiSlop(
    "這不是工具升級，而是組織變革。說白了，底層邏輯就是要賦能團隊閉環。\n工作可以交給 AI，責任還是你的。",
  );
  assert.equal(sloppy.needsHumanize, true);
  assert.ok(sloppy.score >= 5);

  const sloppyEn = detectAiSlop(
    "In today's fast-paced world, it's not just a tool, it's a game-changer.",
  );
  assert.equal(sloppyEn.needsHumanize, true);

  const human = detectAiSlop(
    "這筆 API 帳單本月 USD 500，比上月多了 18%。主要多在圖片生成，建議把草稿圖改成 flare 模式，可省一半時間。",
  );
  assert.equal(human.needsHumanize, false);
});

test("ChatContextMemory persists shared group discussion across bots", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-mem-"));
  const mem = new ChatContextMemory(dir, 5);
  mem.record("oc_xhs", {
    senderType: "user",
    senderName: "boss",
    text: "幫我寫一篇小紅書短筆記",
  });
  mem.record("oc_xhs", {
    senderType: "bot",
    senderName: "文案生成",
    text: "標題：AI 接力做社群",
  });

  const reloaded = new ChatContextMemory(dir, 5);
  const transcript = reloaded.formatTranscript("oc_xhs");
  assert.ok(transcript.includes("幫我寫一篇小紅書短筆記"));
  assert.ok(transcript.includes("[同事 文案生成]"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("buildLarkSchema2Card generates valid Schema 2.0 interactive card with clickable buttons", () => {
  const buttons = getDefaultRoleButtons("copywriter", true);
  const card = buildLarkSchema2Card({
    title: "文案生成",
    markdown: "這篇可以直接發。",
    color: "indigo",
    roleKey: "copywriter",
    jobId: "job-1",
    buttons,
  });
  assert.equal(card.schema, "2.0");
  assert.ok(card.body && typeof card.body === "object");
  const elements = (card.body as { elements: Array<{ tag: string }> }).elements;
  assert.equal(elements[0].tag, "markdown");
  assert.equal(elements[1].tag, "hr");
  assert.equal(elements[2].tag, "column_set");
});
