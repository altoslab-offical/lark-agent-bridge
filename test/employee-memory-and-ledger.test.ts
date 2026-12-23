import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { detectAiSlop } from "../src/roles/anti-ai-lint.js";
import { detectBossIntent } from "../src/roles/boss-intents.js";
import {
  buildLarkSchema2Card,
  buildProgressCard,
  getDefaultRoleButtons,
  isSimplifiedChinese,
} from "../src/roles/card-renderer.js";
import {
  containsSecretLikeText,
  EmployeeMemoryStore,
  isMemoryCue,
} from "../src/roles/employee-memory.js";
import {
  formatMoneyCents,
  hasAccountingAmountCue,
  isValidYearMonth,
  LedgerStore,
  normalizeCurrency,
} from "../src/roles/ledger-store.js";
import { resolveSafeImagePaths } from "../src/roles/role-runner.js";
import { TWITTER_ROLE_KEYS } from "../src/roles/role-config.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lark-emp-test-"));
}

describe("EmployeeMemoryStore (Hardened)", () => {
  it("persists, separates global vs chat, blocks unauthorized global escalation, and avoids numeric sign collisions", () => {
    const dir = makeTempDir();
    try {
      const store = new EmployeeMemoryStore(dir);
      assert.equal(store.formatForPrompt("oc_1").appliedCount, 0);

      // Authorized global rule
      const g1 = store.upsert({
        scope: "global",
        allowGlobal: true,
        bucket: "facts",
        text: "公司注册地为深圳南山，默认开增值税专票",
      });
      assert.equal(g1.saved, true);
      assert.equal(g1.scopeUsed, "global");

      // Unauthorized global request downgrades strictly to chat scope
      const downgraded = store.upsert({
        scope: "global",
        allowGlobal: false,
        chatId: "oc_1",
        bucket: "preferences",
        text: "以后简评不超过 80 字",
      });
      assert.equal(downgraded.saved, true);
      assert.equal(downgraded.scopeUsed, "chat");
      assert.equal(store.formatForPrompt("oc_1").appliedCount, 2);
      assert.equal(store.formatForPrompt("oc_2").appliedCount, 1);

      // Preserve minus sign so "限额-100" and "限额100" never collide
      store.upsert({ scope: "chat", chatId: "oc_1", bucket: "facts", text: "限额-100" });
      store.upsert({ scope: "chat", chatId: "oc_1", bucket: "facts", text: "限额100" });
      assert.equal(store.list("oc_1").chat.facts.length, 2);

      // Chat-scoped forget must NOT delete global rules
      assert.equal(store.forgetByKeyword("深圳南山", "oc_1", { includeGlobal: false }), 0);
      assert.equal(store.list("oc_1").global.facts.length, 1);
      assert.equal(store.forgetByKeyword("80字", "oc_1", { includeGlobal: false }), 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks corrupt JSON overwrite and catches expanded secret formats", () => {
    const dir = makeTempDir();
    try {
      assert.equal(containsSecretLikeText("Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"), true);
      assert.equal(containsSecretLikeText("access_token=abcdef1234567890"), true);
      assert.equal(containsSecretLikeText("卡号 6222 0200 1234 5678"), true);
      assert.equal(isMemoryCue("记住：以后不要用赋能这个词"), true);
      assert.equal(isMemoryCue("今天有什么科技新闻"), false);

      // Simulate corrupted JSON file — must fail closed and preserve original bytes
      const file = path.join(dir, "employee-memory.json");
      fs.writeFileSync(file, "{bad json", "utf8");
      const store = new EmployeeMemoryStore(dir);
      const res = store.upsert({
        scope: "chat",
        chatId: "oc_1",
        bucket: "facts",
        text: "测试规则",
      });
      assert.equal(res.saved, false);
      assert.equal(res.reason, "store_corrupted");
      assert.equal(fs.readFileSync(file, "utf8"), "{bad json");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("LedgerStore (Hardened)", () => {
  it("scopes books by chatId, enforces idempotency, avoids item collision, and rejects invalid inputs", () => {
    const dir = makeTempDir();
    try {
      const ledger = new LedgerStore(dir);
      assert.equal(normalizeCurrency("RMB"), "CNY");
      assert.equal(normalizeCurrency("美金"), "USD");
      assert.equal(normalizeCurrency("USDT"), null);
      assert.equal(isValidYearMonth("2026-13"), false);
      assert.equal(isValidYearMonth("2026-12"), true);
      assert.equal(hasAccountingAmountCue("报销打车 128 元"), true);

      // Same vendor + same amount, DIFFERENT items MUST both record!
      const res = ledger.addEntries([
        {
          month: "2026-12",
          direction: "expense",
          amountCents: 10000,
          currency: "CNY",
          category: "办公",
          item: "耗材",
          counterparty: "京东",
          chatId: "oc_fin",
          sourceMessageId: "m1",
          lineIndex: 0,
        },
        {
          month: "2026-12",
          direction: "expense",
          amountCents: 10000,
          currency: "CNY",
          category: "物流",
          item: "运费",
          counterparty: "京东",
          chatId: "oc_fin",
          sourceMessageId: "m1",
          lineIndex: 1,
        },
        {
          month: "2026-12",
          direction: "expense",
          amountCents: 5000,
          currency: "USDT",
          category: "其他",
          item: "无效币种",
          chatId: "oc_fin",
        },
      ]);
      assert.equal(res.added.length, 2);
      assert.equal(res.duplicates.length, 0);
      assert.equal(res.rejected.length, 1);

      // Re-processing same message id is skipped idempotently
      const replay = ledger.addEntries([
        {
          month: "2026-12",
          direction: "expense",
          amountCents: 10000,
          currency: "CNY",
          category: "办公",
          item: "耗材",
          counterparty: "京东公司",
          chatId: "oc_fin",
          sourceMessageId: "m1",
          lineIndex: 0,
        },
      ]);
      assert.equal(replay.added.length, 0);
      assert.equal(replay.skippedIdempotent.length, 1);

      // Another chat cannot read or reverse `oc_fin` entries!
      assert.equal(ledger.listByMonth("2026-12", "oc_other").length, 0);
      assert.equal(ledger.undoLast("oc_other"), undefined);
      assert.equal(ledger.listByMonth("2026-12", "oc_fin").length, 2);

      // Reverse marks entry reversed cleanly inside authorized chat
      const rev = ledger.undoLast("oc_fin");
      assert.equal(rev?.item, "运费");
      assert.equal(ledger.listByMonth("2026-12", "oc_fin").length, 1);
      assert.equal(formatMoneyCents(-20000, "USD"), "-USD 200");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Schema 2.0, Anti-AI-Slop, Path Guard & Simplified Default", () => {
  it("enforces compliant Schema 2.0 element_ids across all 9 roles and hides approve on blocked/skip/duplicate", () => {
    const idRe = /^[a-zA-Z][a-zA-Z0-9_]{0,19}$/;
    for (const roleKey of TWITTER_ROLE_KEYS) {
      for (const hasArchive of [false, true]) {
        const card = buildLarkSchema2Card({
          title: roleKey,
          markdown: "🟢 结论先行\n- 内容",
          roleKey,
          jobId: "job-1",
          buttons: getDefaultRoleButtons(roleKey, hasArchive, true),
        }) as {
          body: { elements: Array<{ tag: string; columns?: Array<{ elements: Array<{ element_id?: string }> }> }> };
        };
        for (const el of card.body.elements) {
          for (const col of el.columns ?? []) {
            for (const item of col.elements) {
              if (item.element_id) {
                assert.match(item.element_id, idRe, `Invalid element_id: ${item.element_id}`);
              }
            }
          }
        }
      }
    }

    assert.equal(
      getDefaultRoleButtons("patrol-humor", false, true, "skip").some((b) => b.action === "approve"),
      false,
    );
    assert.equal(
      getDefaultRoleButtons("accountant", false, true, "duplicate").some((b) => b.action === "approve"),
      false,
    );
    assert.equal(
      getDefaultRoleButtons("qa-director", true, true, "revise").some((b) => b.action === "approve"),
      false,
    );
  });

  it("defaults to Simplified Chinese and switches to Traditional only when Traditional clearly dominates", () => {
    assert.equal(isSimplifiedChinese("出图"), true);
    assert.equal(isSimplifiedChinese("写信"), true);
    assert.equal(isSimplifiedChinese("改短"), true);
    assert.equal(isSimplifiedChinese("ok"), true);
    assert.equal(isSimplifiedChinese("請幫我確認這份合約的條款"), false);
  });

  it("blocks arbitrary paths outside dataDir in resolveSafeImagePaths", () => {
    const dir = makeTempDir();
    try {
      const okImg = path.join(dir, "sample.png");
      fs.writeFileSync(okImg, Buffer.from([137, 80, 78, 71]));
      const safe = resolveSafeImagePaths(
        ["/etc/passwd", `${dir}/../etc/hosts`, path.join(dir, "notes.txt"), okImg],
        dir,
      );
      assert.deepEqual(safe, [fs.realpathSync(okImg)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches prohibited AI clichés (including comma-less) while allowing warm boss greetings", () => {
    for (const bad of ["不是买量而是留存", "说白了", "赋能", "笑死我了", "如果您还有任何问题"]) {
      assert.equal(detectAiSlop(bad).needsHumanize, true, `Should catch: ${bad}`);
    }
    const warm = detectAiSlop("好的老板，这版合同替您过完了，第 4 条赔偿没设上限，建议改成以合同总金额为上限。");
    assert.equal(warm.score, 0);
    assert.equal(warm.needsHumanize, false);

    assert.deepEqual(detectBossIntent("你记住什么了"), { kind: "list_memory" });
    assert.deepEqual(detectBossIntent("忘记80字"), { kind: "forget_memory", keyword: "80字" });
    assert.deepEqual(detectBossIntent("本月账本"), { kind: "view_ledger" });
    assert.deepEqual(detectBossIntent("撤销上一笔"), { kind: "undo_ledger" });
  });
});
