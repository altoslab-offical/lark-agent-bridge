import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMessageText,
  isBotMentioned,
  parseCommand,
  stripBotMentions,
} from "../src/commands.js";
import type { IncomingMessage } from "../src/types.js";

test("parseCommand: parses control commands and plain prompts", () => {
  assert.deepEqual(parseCommand("/help"), { type: "help" });
  assert.deepEqual(parseCommand("/status"), { type: "status" });
  assert.deepEqual(parseCommand("/whoami"), { type: "whoami" });
  assert.deepEqual(parseCommand("/new"), { type: "new" });
  assert.deepEqual(parseCommand("/stop"), { type: "stop" });
  assert.deepEqual(parseCommand("/allow"), { type: "allow", requestId: undefined });
  assert.deepEqual(parseCommand("/allow req_99"), { type: "allow", requestId: "req_99" });
  assert.deepEqual(parseCommand("/deny"), { type: "deny", requestId: undefined });
  assert.deepEqual(parseCommand("/reject req_7"), { type: "deny", requestId: "req_7" });
  assert.deepEqual(parseCommand("/claude"), { type: "claude", model: undefined });
  assert.deepEqual(parseCommand("/claude claude-sonnet-4-5"), {
    type: "claude",
    model: "claude-sonnet-4-5",
  });
  assert.deepEqual(parseCommand("/codex gpt-5"), {
    type: "codex",
    model: "gpt-5",
  });
  assert.deepEqual(parseCommand("/dual fix race condition"), {
    type: "dual",
    prompt: "fix race condition",
  });
  assert.deepEqual(parseCommand("/cwd /Users/me/My App"), {
    type: "cwd",
    path: "/Users/me/My App",
  });
  assert.deepEqual(parseCommand("/mode auto"), { type: "mode", mode: "auto" });
  assert.deepEqual(parseCommand("/mode bad"), { type: "mode", raw: "bad" });
  assert.deepEqual(parseCommand("幫我看一下 git log"), {
    type: "prompt",
    prompt: "幫我看一下 git log",
  });
});

test("stripBotMentions: strips placeholder keys cleanly", () => {
  assert.equal(
    stripBotMentions("@_user_1   /claude   sonnet", [{ key: "@_user_1" }]),
    "/claude sonnet",
  );
  assert.equal(stripBotMentions("@_user_2 hello world"), "hello world");
});

test("extractMessageText: handles text, post with embedded img, image, and file", () => {
  assert.deepEqual(
    extractMessageText("text", JSON.stringify({ text: "hello" })),
    { text: "hello", attachments: [] },
  );

  const postPayload = {
    zh_cn: {
      title: "Bug Report",
      content: [
        [
          { tag: "text", text: "See screenshot: " },
          { tag: "a", text: "link", href: "https://example.com" },
        ],
        [{ tag: "img", image_key: "img_123" }],
      ],
    },
  };
  assert.deepEqual(extractMessageText("post", JSON.stringify(postPayload)), {
    text: "Bug Report\nSee screenshot: link (https://example.com)",
    attachments: [{ type: "image", fileKey: "img_123" }],
  });

  assert.deepEqual(
    extractMessageText("image", JSON.stringify({ image_key: "img_9" })),
    { text: "", attachments: [{ type: "image", fileKey: "img_9" }] },
  );

  assert.deepEqual(
    extractMessageText(
      "file",
      JSON.stringify({ file_key: "file_7", file_name: "spec.pdf" }),
    ),
    {
      text: "",
      attachments: [{ type: "file", fileKey: "file_7", fileName: "spec.pdf" }],
    },
  );
});

test("isBotMentioned: always true in p2p, strict in group when botOpenId known", () => {
  const base: IncomingMessage = {
    region: "lark",
    messageId: "m1",
    chatId: "c1",
    chatType: "p2p",
    senderOpenId: "ou_1",
    messageType: "text",
    rawContent: '{"text":"hi"}',
    mentions: [],
  };

  assert.equal(isBotMentioned(base, "ou_bot"), true);
  assert.equal(isBotMentioned({ ...base, chatType: "group" }, "ou_bot"), false);
  assert.equal(
    isBotMentioned(
      { ...base, chatType: "group", mentions: [{ openId: "ou_other" }] },
      "ou_bot",
    ),
    false,
  );
  assert.equal(
    isBotMentioned(
      { ...base, chatType: "group", mentions: [{ openId: "ou_bot" }] },
      "ou_bot",
    ),
    true,
  );
  assert.equal(
    isBotMentioned(
      { ...base, chatType: "group", mentions: [{ openId: "ou_unknown" }] },
      undefined,
    ),
    true,
  );
});
