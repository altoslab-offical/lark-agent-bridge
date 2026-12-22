import assert from "node:assert/strict";
import test from "node:test";
import { ChatQueue } from "../src/chat-queue.js";
import { MessageDeduplicator } from "../src/dedup.js";

test("MessageDeduplicator: blocks duplicates within TTL, allows after expiry, bounds size", () => {
  let now = 1000;
  const dedup = new MessageDeduplicator(500, 2, () => now);

  assert.equal(dedup.isDuplicate("a"), false);
  assert.equal(dedup.isDuplicate("a"), true);

  now = 1600;
  assert.equal(dedup.isDuplicate("a"), false);

  assert.equal(dedup.isDuplicate("b"), false);
  assert.equal(dedup.isDuplicate("c"), false);
  assert.equal(dedup.size, 2);
  // "a" was evicted because maxEntries=2
  assert.equal(dedup.isDuplicate("a"), false);
});

test("ChatQueue: runs same chat serially and different chats concurrently", async () => {
  const queue = new ChatQueue();
  const events: string[] = [];

  const t1 = queue.enqueue("lark:c1", async () => {
    events.push("c1-start-1");
    await new Promise((r) => setTimeout(r, 30));
    events.push("c1-end-1");
  });
  const t2 = queue.enqueue("lark:c1", async () => {
    events.push("c1-start-2");
    events.push("c1-end-2");
  });
  const t3 = queue.enqueue("lark:c2", async () => {
    events.push("c2-start");
    events.push("c2-end");
  });

  assert.equal(t1.position, 0);
  assert.equal(t2.position, 1);
  assert.equal(t3.position, 0);

  await Promise.all([t1.done, t2.done, t3.done]);

  assert.ok(events.indexOf("c1-end-1") < events.indexOf("c1-start-2"));
  assert.ok(events.includes("c2-start"));
});

test("ChatQueue: abort signals running task and clears pending queue", async () => {
  const queue = new ChatQueue();
  let aborted = false;
  let pendingRan = false;

  const running = queue.enqueue("feishu:c1", async (signal) => {
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        resolve();
      });
    });
  });
  const pending = queue.enqueue("feishu:c1", async () => {
    pendingRan = true;
  });

  const abortRes = queue.abort("feishu:c1");
  assert.deepEqual(abortRes, { abortedRunning: true, clearedPending: 1 });

  await Promise.all([running.done, pending.done]);
  assert.equal(aborted, true);
  assert.equal(pendingRan, false);
});
