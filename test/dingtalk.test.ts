import assert from "node:assert/strict";
import test from "node:test";
import { DingTalkApiClient } from "../src/dingtalk/api.js";
import {
  DingTalkStreamingCard,
  splitMarkdownChunks,
  type DingTalkCardTransport,
} from "../src/dingtalk/card-streamer.js";
import { parseDingTalkRobotEvent } from "../src/dingtalk/dingtalk-bridge.js";

test("parseDingTalkRobotEvent: handles text, richText, picture, file, audio, and group/p2p", () => {
  const textEvent = parseDingTalkRobotEvent(
    JSON.stringify({
      msgId: "dt_m1",
      conversationId: "cid_1",
      conversationType: "1",
      senderStaffId: "staff_alice",
      senderId: "sender_fallback",
      msgtype: "text",
      text: { content: "  /status  " },
      sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=abc",
      sessionWebhookExpiredTime: 9999999999999,
      robotCode: "dt_bot",
    }),
  );
  assert.ok(textEvent);
  assert.equal(textEvent.messageId, "dt_m1");
  assert.equal(textEvent.isGroup, false);
  assert.equal(textEvent.senderOpenId, "staff_alice");
  assert.equal(textEvent.text, "/status");

  const richEvent = parseDingTalkRobotEvent(
    JSON.stringify({
      msgId: "dt_m2",
      conversationId: "cid_grp",
      conversationType: "2",
      senderId: "ext_user_1",
      msgtype: "richText",
      content: {
        richText: [
          { text: "請看這張圖" },
          { type: "picture", downloadCode: "dl_img_1" },
        ],
      },
    }),
  );
  assert.ok(richEvent);
  assert.equal(richEvent.isGroup, true);
  assert.equal(richEvent.senderOpenId, "ext_user_1");
  assert.equal(richEvent.text, "請看這張圖");
  assert.deepEqual(richEvent.attachments, [
    { type: "image", fileKey: "dl_img_1" },
  ]);

  const fileEvent = parseDingTalkRobotEvent(
    JSON.stringify({
      msgId: "dt_m3",
      conversationId: "cid_1",
      conversationType: "1",
      senderStaffId: "staff_alice",
      msgtype: "file",
      content: { downloadCode: "dl_file_1", fileName: "prd.pdf" },
    }),
  );
  assert.deepEqual(fileEvent?.attachments, [
    { type: "file", fileKey: "dl_file_1", fileName: "prd.pdf" },
  ]);

  const picEvent = parseDingTalkRobotEvent(
    JSON.stringify({
      msgId: "dt_m4",
      conversationId: "cid_1",
      conversationType: "1",
      senderStaffId: "staff_alice",
      msgtype: "picture",
      content: { downloadCode: "dl_pic_1" },
    }),
  );
  assert.deepEqual(picEvent?.attachments, [
    { type: "image", fileKey: "dl_pic_1" },
  ]);

  const audioEvent = parseDingTalkRobotEvent(
    JSON.stringify({
      msgId: "dt_m5",
      conversationId: "cid_1",
      conversationType: "1",
      senderStaffId: "staff_alice",
      msgtype: "audio",
      content: { recognition: "幫我檢查測試失敗的原因" },
    }),
  );
  assert.equal(audioEvent?.text, "幫我檢查測試失敗的原因");
});

test("DingTalkStreamingCard: AI card path streams cumulative updates and sends full overflow markdown", async () => {
  const created: Array<Record<string, unknown>> = [];
  const streamed: Array<{ content: string; isFinalize: boolean; isError?: boolean }> = [];
  const fallbacks: Array<{ title: string; markdown: string }> = [];

  const transport: DingTalkCardTransport = {
    createAndDeliverCard: async (params) => {
      created.push(params);
    },
    streamCardContent: async (params) => {
      streamed.push({
        content: params.content,
        isFinalize: params.isFinalize,
        isError: params.isError,
      });
    },
    sendFallbackMarkdown: async (title, markdown) => {
      fallbacks.push({ title, markdown });
    },
  };

  const card = new DingTalkStreamingCard(transport, {
    conversationId: "cid_1",
    isGroup: false,
    userId: "staff_alice",
    robotCode: "dt_bot",
    title: "CLAUDE",
    cardTemplateId: "tpl_123",
    streamMaxChars: 100,
    chunkMaxChars: 500,
    flushMs: 150,
  });

  await card.start();
  assert.equal(created.length, 1);

  card.push("Short draft");
  const longFinal = "Line\n".repeat(40); // 200 chars > streamMaxChars 100
  await card.finish(longFinal, "done");

  assert.ok(streamed.length >= 1);
  assert.equal(streamed.at(-1)?.isFinalize, true);
  assert.ok((streamed.at(-1)?.content.length ?? 0) <= 100);

  // Full un-truncated text must be sent via fallback markdown on overflow
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0]?.markdown, longFinal.trim());
});

test("DingTalkStreamingCard: falls back cleanly without template and splits oversized chunks", async () => {
  const fallbacks: Array<{ title: string; markdown: string }> = [];

  const transport: DingTalkCardTransport = {
    createAndDeliverCard: async () => {
      throw new Error("should not be called");
    },
    streamCardContent: async () => {
      throw new Error("should not be called");
    },
    sendFallbackMarkdown: async (title, markdown) => {
      fallbacks.push({ title, markdown });
    },
  };

  const card = new DingTalkStreamingCard(transport, {
    conversationId: "cid_grp",
    isGroup: true,
    robotCode: "dt_bot",
    title: "CODEX",
    chunkMaxChars: 50,
  });

  await card.start();
  card.push("intermediate 1");
  card.push("intermediate 2");
  await card.finish(`${"a".repeat(35)}\n${"b".repeat(35)}\n${"c".repeat(35)}`, "done");

  assert.ok(fallbacks.length >= 2);
  assert.ok(fallbacks.every((f) => f.markdown.length <= 50));
  assert.equal(splitMarkdownChunks("short", 100).length, 1);
});

test("DingTalkApiClient: caches OAuth token, refreshes on expiry, downloads files, and routes proactive messages", async () => {
  let now = 10_000;
  let tokenFetches = 0;
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ url, method, body });

    if (url.endsWith("/v1.0/oauth2/accessToken")) {
      tokenFetches += 1;
      return new Response(
        JSON.stringify({ accessToken: `tok_${tokenFetches}`, expireIn: 7200 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/v1.0/robot/messageFiles/download")) {
      return new Response(
        JSON.stringify({ downloadUrl: "https://example.com/tmp-file" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ processQueryKey: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const api = new DingTalkApiClient({
    clientId: "dt_key",
    clientSecret: "dt_sec",
    fetchImpl: mockFetch,
    nowFn: () => now,
  });

  const dl = await api.downloadRobotFile("code_1", "bot_1");
  assert.equal(dl, "https://example.com/tmp-file");

  // Cached token reused within TTL
  await api.sendProactiveMessage({
    isGroup: false,
    conversationId: "cid_1",
    userId: "staff_alice",
    robotCode: "bot_1",
    title: "Hi",
    markdown: "Body",
  });
  assert.equal(tokenFetches, 1);

  // Advance past expiry (7200s - 300s buffer = 6900s) -> token refreshes
  now += 7_000 * 1000;
  await api.sendProactiveMessage({
    isGroup: true,
    conversationId: "cid_grp",
    robotCode: "bot_1",
    title: "Group Hi",
    markdown: "Body",
  });
  assert.equal(tokenFetches, 2);

  assert.ok(calls.some((c) => c.url.endsWith("/v1.0/robot/oToMessages/batchSend")));
  assert.ok(calls.some((c) => c.url.endsWith("/v1.0/robot/groupMessages/send")));
});
