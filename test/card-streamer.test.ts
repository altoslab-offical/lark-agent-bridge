import assert from "node:assert/strict";
import test from "node:test";
import {
  StreamingCard,
  truncateCardMarkdown,
  type LarkCardTransport,
} from "../src/lark/card-streamer.js";

test("StreamingCard: CardKit happy path uses monotonic sequences and disables streaming_mode on finish", async () => {
  const calls: Array<{ kind: string; seq?: number; content?: string; streamingMode?: boolean }> = [];

  const transport: LarkCardTransport = {
    createCardEntity: async (cardJson) => {
      const parsed = JSON.parse(cardJson) as { config: { streaming_mode: boolean } };
      calls.push({ kind: "create", streamingMode: parsed.config.streaming_mode });
      return "card_123";
    },
    sendMessage: async (params) => {
      calls.push({ kind: "send", content: params.content });
      return "msg_123";
    },
    streamCardElementContent: async (params) => {
      calls.push({ kind: "stream", seq: params.sequence, content: params.content });
    },
    updateCardSettings: async (params) => {
      const parsed = JSON.parse(params.settings) as { config: { streaming_mode: boolean } };
      calls.push({
        kind: "settings",
        seq: params.sequence,
        streamingMode: parsed.config.streaming_mode,
      });
    },
    patchMessageCard: async () => {
      calls.push({ kind: "patch" });
    },
  };

  const card = new StreamingCard(transport, {
    chatId: "oc_1",
    title: "CLAUDE",
    flushMs: 100,
  });

  await card.start();
  card.push("Hello");
  await new Promise((r) => setTimeout(r, 120));
  card.push("Hello World");
  await card.finish("Hello World!", "done");

  assert.equal(calls[0]?.kind, "create");
  assert.equal(calls[0]?.streamingMode, true);
  assert.equal(calls[1]?.kind, "send");
  assert.deepEqual(JSON.parse(calls[1]!.content!), {
    type: "card",
    data: { card_id: "card_123" },
  });

  const seqCalls = calls.filter((c) => c.seq !== undefined);
  assert.ok(seqCalls.length >= 2);
  for (let i = 1; i < seqCalls.length; i++) {
    assert.equal(seqCalls[i]!.seq, seqCalls[i - 1]!.seq! + 1);
  }

  const last = calls.at(-1);
  assert.equal(last?.kind, "settings");
  assert.equal(last?.streamingMode, false);
});

test("StreamingCard: falls back to im.v1.message.patch when CardKit create fails", async () => {
  const patchContents: string[] = [];

  const transport: LarkCardTransport = {
    createCardEntity: async () => {
      throw new Error("no permission cardkit:card:write");
    },
    sendMessage: async () => "msg_fallback",
    streamCardElementContent: async () => {
      throw new Error("should not call stream");
    },
    updateCardSettings: async () => {
      throw new Error("should not call settings");
    },
    patchMessageCard: async (params) => {
      patchContents.push(params.content);
    },
  };

  const card = new StreamingCard(transport, {
    chatId: "oc_1",
    title: "CODEX",
    onWarn: () => {},
  });

  await card.start();
  await card.finish("Final answer", "done");

  assert.equal(patchContents.length, 1);
  assert.match(patchContents[0]!, /Final answer/);
});

test("truncateCardMarkdown: caps oversized text cleanly", () => {
  const long = "A".repeat(10_000) + "B".repeat(20_000);
  const out = truncateCardMarkdown(long, 1000);
  assert.ok(out.length <= 1000);
  assert.match(out, /內容過長/);
});
