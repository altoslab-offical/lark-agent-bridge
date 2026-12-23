import fs from "node:fs";
import path from "node:path";

export type LedgerDirection = "income" | "expense" | "payroll";

export interface LedgerEntry {
  id: string;
  month: string; // YYYY-MM (01..12)
  direction: LedgerDirection;
  amountCents: number; // safe integer minor units
  currency: string; // allowlisted: CNY, USD, TWD, HKD, EUR, JPY
  category: string;
  item: string;
  counterparty?: string;
  invoiceStatus?: string;
  invoiceNumber?: string;
  chatId?: string;
  createdBy?: string;
  lineIndex?: number;
  status?: "active" | "reversed";
  reversedAt?: string;
  dedupKey: string;
  recordedAt: string;
  recordedDate: string; // Asia/Shanghai YYYY-MM-DD
  sourceMessageId?: string;
}

export interface DuplicateHit {
  incoming: Omit<LedgerEntry, "id" | "dedupKey" | "recordedAt" | "recordedDate">;
  existing: LedgerEntry;
}

export interface MonthlyCurrencyTotals {
  currency: string;
  incomeCents: number;
  expenseCents: number;
  payrollCents: number;
  netCents: number;
  count: number;
}

export interface LedgerAddResult {
  added: LedgerEntry[];
  duplicates: DuplicateHit[];
  skippedIdempotent: LedgerEntry[];
  rejected: Array<{ item: string; reason: string }>;
}

const ALLOWED_CURRENCIES = new Set(["CNY", "USD", "TWD", "HKD", "EUR", "JPY"]);

const CURRENCY_ALIAS: Record<string, string> = {
  RMB: "CNY",
  "人民幣": "CNY",
  "人民币": "CNY",
  "元": "CNY",
  "塊": "CNY",
  "块": "CNY",
  "￥": "CNY",
  "¥": "CNY",
  CNY: "CNY",
  USD: "USD",
  "美金": "USD",
  "美元": "USD",
  "$": "USD",
  TWD: "TWD",
  "台幣": "TWD",
  "台币": "TWD",
  "新台幣": "TWD",
  "新台币": "TWD",
  NTD: "TWD",
  HKD: "HKD",
  "港幣": "HKD",
  "港币": "HKD",
  EUR: "EUR",
  "歐元": "EUR",
  "欧元": "EUR",
  JPY: "JPY",
  "日圓": "JPY",
  "日元": "JPY",
};

const ACCOUNTING_AMOUNT_RE =
  /(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\s*(?:元|塊|块|萬|万|RMB|CNY|USD|TWD|NTD|HKD|EUR|JPY|美金|美元|人民幣|人民币|台幣|台币|港幣|港币|歐元|欧元|日元|日圓)|(?:[¥￥$])\s*\d/i;

export function normalizeCurrency(raw?: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const mapped = CURRENCY_ALIAS[trimmed] ?? CURRENCY_ALIAS[trimmed.toUpperCase()];
  if (mapped && ALLOWED_CURRENCIES.has(mapped)) return mapped;
  return null;
}

export function isValidYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function formatBusinessDate(date: Date = new Date(), timeZone = "Asia/Shanghai"): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function currentYearMonth(date: Date = new Date(), timeZone = "Asia/Shanghai"): string {
  return formatBusinessDate(date, timeZone).slice(0, 7);
}

export function formatMoneyCents(cents: number, currency: string): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents) / 100;
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${currency} ${formatted}`;
}

function parseStrictAmountToCents(raw: unknown): number | null {
  if (typeof raw === "boolean" || raw === null || raw === undefined) return null;
  const str = typeof raw === "string" ? raw.replace(/,/g, "").trim() : typeof raw === "number" ? String(raw) : "";
  if (!/^\d+(?:\.\d{1,2})?$/.test(str)) return null;
  const [whole, frac = ""] = str.split(".");
  const padded = frac.padEnd(2, "0");
  const cents = Number(whole) * 100 + Number(padded);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

/**
 * Includes BOTH normalized item AND counterparty so paying the same vendor
 * 100 CNY for supplies and 100 CNY for shipping does NOT falsely collide.
 */
function buildDedupKey(entry: {
  chatId?: string;
  month: string;
  direction: LedgerDirection;
  currency: string;
  amountCents: number;
  counterparty?: string;
  item: string;
  invoiceNumber?: string;
}): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s，。、；："'()（）\-—_]/g, "")
      .slice(0, 40);
  if (entry.invoiceNumber?.trim()) {
    return `${entry.chatId ?? "global"}|inv:${norm(entry.invoiceNumber)}`;
  }
  return `${entry.chatId ?? "global"}|${entry.month}|${entry.direction}|${entry.currency}|${entry.amountCents}|${norm(entry.counterparty ?? "")}|${norm(entry.item)}`;
}

export function hasAccountingAmountCue(text: string): boolean {
  return ACCOUNTING_AMOUNT_RE.test(text);
}

/**
 * Deterministic structured accounting ledger (`data/ledger.json`).
 * - Fails closed on corrupt JSON (never overwrites history).
 * - Reloads from disk prior to mutations.
 * - Strictly scoped by `chatId` so groups cannot read or reverse each other's books.
 * - Uses integer minor units (cents) and safe-integer checks.
 */
export class LedgerStore {
  private readonly filePath: string;
  private entries: LedgerEntry[] = [];
  private loadCorrupted = false;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "ledger.json");
    this.entries = this.readEntriesOrEmpty();
  }

  private readEntriesOrEmpty(): LedgerEntry[] {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.loadCorrupted = false;
        return [];
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(raw)) {
        throw new Error("ledger.json root is not an array");
      }
      this.loadCorrupted = false;
      return raw as LedgerEntry[];
    } catch (err) {
      this.loadCorrupted = true;
      console.error("[ledger-store] Failed to read ledger; refusing to overwrite:", err);
      return [];
    }
  }

  private persist(nextEntries: LedgerEntry[]): void {
    if (this.loadCorrupted) {
      throw new Error("账本文件损坏，已停止写入以保护历史账目。");
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nextEntries, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
    this.entries = nextEntries;
  }

  addEntries(
    inputs: Array<Omit<LedgerEntry, "id" | "dedupKey" | "recordedAt" | "recordedDate">>,
    options?: { allowDuplicate?: boolean },
  ): LedgerAddResult {
    const added: LedgerEntry[] = [];
    const duplicates: DuplicateHit[] = [];
    const skippedIdempotent: LedgerEntry[] = [];
    const rejected: Array<{ item: string; reason: string }> = [];

    const fresh = this.readEntriesOrEmpty();
    if (this.loadCorrupted) {
      return {
        added,
        duplicates,
        skippedIdempotent,
        rejected: [{ item: "ledger", reason: "store_corrupted" }],
      };
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const recordedDate = formatBusinessDate(nowDate);

    for (let idx = 0; idx < inputs.length; idx++) {
      const raw = inputs[idx];
      const item = (raw.item ?? "").trim().slice(0, 120) || "未分类项目";
      if (!Number.isSafeInteger(raw.amountCents) || raw.amountCents <= 0) {
        rejected.push({ item, reason: "invalid_amount" });
        continue;
      }
      const currency = normalizeCurrency(raw.currency);
      if (!currency) {
        rejected.push({ item, reason: `unsupported_currency:${raw.currency}` });
        continue;
      }
      if (!isValidYearMonth(raw.month)) {
        rejected.push({ item, reason: `invalid_month:${raw.month}` });
        continue;
      }
      if (raw.direction !== "income" && raw.direction !== "expense" && raw.direction !== "payroll") {
        rejected.push({ item, reason: `invalid_direction:${String(raw.direction)}` });
        continue;
      }

      const lineIndex = raw.lineIndex ?? idx;
      // Idempotency guard: exact same (chatId, sourceMessageId, lineIndex) never double-records.
      if (raw.sourceMessageId) {
        const already = fresh.find(
          (e) =>
            (e.chatId ?? "") === (raw.chatId ?? "") &&
            e.sourceMessageId === raw.sourceMessageId &&
            (e.lineIndex ?? -1) === lineIndex,
        );
        if (already) {
          skippedIdempotent.push(already);
          continue;
        }
      }

      const counterparty = raw.counterparty?.trim().slice(0, 80) || undefined;
      const invoiceNumber = raw.invoiceNumber?.trim().slice(0, 60) || undefined;
      const dedupKey = buildDedupKey({
        chatId: raw.chatId,
        month: raw.month,
        direction: raw.direction,
        currency,
        amountCents: raw.amountCents,
        counterparty,
        item,
        invoiceNumber,
      });

      const existing = fresh.find((e) => e.status !== "reversed" && e.dedupKey === dedupKey);
      if (existing && !options?.allowDuplicate) {
        duplicates.push({
          incoming: { ...raw, currency, item, counterparty, invoiceNumber, lineIndex },
          existing,
        });
        continue;
      }

      const entry: LedgerEntry = {
        id: `lg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        month: raw.month,
        direction: raw.direction,
        amountCents: raw.amountCents,
        currency,
        category: raw.category.trim().slice(0, 40) || "其他",
        item,
        counterparty,
        invoiceStatus: raw.invoiceStatus?.trim().slice(0, 60) || undefined,
        invoiceNumber,
        chatId: raw.chatId,
        createdBy: raw.createdBy,
        lineIndex,
        status: "active",
        dedupKey,
        recordedAt: nowIso,
        recordedDate,
        sourceMessageId: raw.sourceMessageId,
      };
      fresh.push(entry);
      added.push(entry);
    }

    if (added.length > 0) this.persist(fresh);
    return { added, duplicates, skippedIdempotent, rejected };
  }

  /**
   * Reverses (never hard-deletes) the latest active entry scoped to the caller's `chatId`.
   */
  undoLast(chatId?: string): LedgerEntry | undefined {
    const fresh = this.readEntriesOrEmpty();
    if (this.loadCorrupted) return undefined;
    for (let i = fresh.length - 1; i >= 0; i--) {
      const e = fresh[i];
      if (e.status === "reversed") continue;
      if (chatId && e.chatId !== chatId) continue;
      e.status = "reversed";
      e.reversedAt = new Date().toISOString();
      this.persist(fresh);
      return e;
    }
    return undefined;
  }

  listByMonth(month: string = currentYearMonth(), chatId?: string): LedgerEntry[] {
    const fresh = this.readEntriesOrEmpty();
    return fresh.filter(
      (e) =>
        e.month === month &&
        e.status !== "reversed" &&
        (!chatId || e.chatId === chatId),
    );
  }

  getMonthlySummary(
    month: string = currentYearMonth(),
    chatId?: string,
  ): MonthlyCurrencyTotals[] {
    const byCur = new Map<string, MonthlyCurrencyTotals>();
    for (const e of this.listByMonth(month, chatId)) {
      let bucket = byCur.get(e.currency);
      if (!bucket) {
        bucket = {
          currency: e.currency,
          incomeCents: 0,
          expenseCents: 0,
          payrollCents: 0,
          netCents: 0,
          count: 0,
        };
        byCur.set(e.currency, bucket);
      }
      if (e.direction === "income") {
        const next = bucket.incomeCents + e.amountCents;
        if (!Number.isSafeInteger(next)) throw new Error("账本金额超出安全整数范围");
        bucket.incomeCents = next;
      } else if (e.direction === "payroll") {
        const next = bucket.payrollCents + e.amountCents;
        if (!Number.isSafeInteger(next)) throw new Error("账本金额超出安全整数范围");
        bucket.payrollCents = next;
      } else {
        const next = bucket.expenseCents + e.amountCents;
        if (!Number.isSafeInteger(next)) throw new Error("账本金额超出安全整数范围");
        bucket.expenseCents = next;
      }
      bucket.netCents = bucket.incomeCents - bucket.expenseCents - bucket.payrollCents;
      bucket.count += 1;
    }
    return Array.from(byCur.values()).sort((a, b) => a.currency.localeCompare(b.currency));
  }

  formatSnapshotForPrompt(
    months: string | string[] = currentYearMonth(),
    duplicates: DuplicateHit[] = [],
    chatId?: string,
  ): string {
    const monthList = Array.from(
      new Set((Array.isArray(months) ? months : [months]).filter(isValidYearMonth)),
    );
    if (monthList.length === 0) monthList.push(currentYearMonth());

    const lines: string[] = [];
    for (const month of monthList) {
      const entries = this.listByMonth(month, chatId);
      const monthDups = duplicates.filter((d) => d.incoming.month === month);
      if (entries.length === 0 && monthDups.length === 0) continue;

      lines.push(
        `【公司账本即时快照（${month}・程序精确计算，严禁自行心算改写总额）】`,
      );
      for (const t of this.getMonthlySummary(month, chatId)) {
        lines.push(
          `- ${t.currency}（${t.count} 笔）：进账 ${formatMoneyCents(t.incomeCents, t.currency)}｜支出 ${formatMoneyCents(t.expenseCents, t.currency)}｜薪资 ${formatMoneyCents(t.payrollCents, t.currency)}｜净额 ${formatMoneyCents(t.netCents, t.currency)}`,
        );
      }

      if (monthDups.length > 0) {
        lines.push("⚠️ **系统检测到疑似重复报销/重复账单（务必第一行提醒老板先别打款）**：");
        for (const d of monthDups) {
          lines.push(
            `- ${d.incoming.item}（${formatMoneyCents(d.incoming.amountCents, d.incoming.currency)}）与 ${d.existing.recordedDate || d.existing.recordedAt.slice(0, 10)} 已入账记录重复`,
          );
        }
      }

      const recent = entries.slice(-8);
      if (recent.length > 0) {
        lines.push("近期明细：");
        for (const e of recent) {
          const dirLabel =
            e.direction === "income" ? "进账" : e.direction === "payroll" ? "薪资" : "支出";
          lines.push(
            `- [${dirLabel}] ${e.item} ${formatMoneyCents(e.amountCents, e.currency)}（${e.category}${e.invoiceStatus ? `｜${e.invoiceStatus}` : ""}）`,
          );
        }
      }
    }

    return lines.join("\n");
  }

  formatMonthlyReportForBoss(
    month: string,
    simplified = true,
    chatId?: string,
  ): string {
    const entries = this.listByMonth(month, chatId);
    if (entries.length === 0) {
      return simplified
        ? `${month} 目前还没有入账记录。直接把支出、进账或薪资发本群，我会自动记账并核对重复单。`
        : `${month} 目前還沒有入帳紀錄。直接把支出、進帳或薪資發本群，我會自動記帳並核對重複單。`;
    }
    const totals = this.getMonthlySummary(month, chatId);
    const lines: string[] = [
      `**${month} ${simplified ? "账本汇总" : "帳本彙總"}**（${entries.length} ${simplified ? "笔" : "筆"}）`,
    ];
    for (const t of totals) {
      lines.push(
        `- **${t.currency}**：${simplified ? "进账" : "進帳"} ${formatMoneyCents(t.incomeCents, t.currency)}｜支出 ${formatMoneyCents(t.expenseCents, t.currency)}｜${simplified ? "薪资" : "薪資"} ${formatMoneyCents(t.payrollCents, t.currency)}｜${simplified ? "净额" : "淨額"} ${formatMoneyCents(t.netCents, t.currency)}`,
      );
    }
    lines.push(simplified ? "\n最近明细：" : "\n最近明細：");
    for (const e of entries.slice(-10)) {
      const dir =
        e.direction === "income"
          ? simplified ? "进" : "進"
          : e.direction === "payroll"
            ? "薪"
            : "出";
      lines.push(`- [${dir}] ${e.item}｜${formatMoneyCents(e.amountCents, e.currency)}（${e.category}）`);
    }
    lines.push(simplified ? "\n记错了直接说「撤销上一笔」即可冲销。" : "\n記錯了直接說「撤銷上一筆」即可沖銷。");
    return lines.join("\n");
  }
}

export type ExtractedLedgerInput = Omit<
  LedgerEntry,
  "id" | "dedupKey" | "recordedAt" | "recordedDate"
>;

export type LedgerExtractResult =
  | { status: "ok"; entries: ExtractedLedgerInput[]; rejected: string[] }
  | { status: "empty"; entries: []; rejected: [] }
  | { status: "failed"; entries: []; rejected: [] };

/**
 * Extracts structured ledger items ONLY (no math!) using `claude-haiku-5-5`.
 * Uses strict decimal-string, currency-allowlist, direction-allowlist, and month validation.
 */
export async function extractLedgerEntriesWithAi(params: {
  anthropicApiKey: string;
  baseUrl?: string;
  text: string;
  defaultMonth?: string;
  signal?: AbortSignal;
}): Promise<LedgerExtractResult> {
  if (!hasAccountingAmountCue(params.text)) {
    return { status: "empty", entries: [], rejected: [] };
  }
  const defaultMonth =
    params.defaultMonth && isValidYearMonth(params.defaultMonth)
      ? params.defaultMonth
      : currentYearMonth();
  const baseUrl = (params.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");

  try {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": params.anthropicApiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 500,
        system: [
          "你是企业会计入账抽取器。只抽取「已明确发生且要求记账/报销」的真实收支项目。",
          `默认月份：${defaultMonth}`,
          "硬规则：",
          "1. 举例、假设、试算或写作素材（如「试算月薪2万扣税」「写篇文章举例报销了200元」）→ 返回 `{\"entries\":[]}`。",
          "2. `amount`: 必须是纯十进制字符串（元，最多 2 位小数，如 \"1200.50\"）。",
          "3. `currency`: 严格限于 `CNY` | `USD` | `TWD` | `HKD` | `EUR` | `JPY`（未写明默认 `CNY`，遇到加密币等不确定币种直接不抽取）。",
          "4. `direction`: 严格限于 `income` | `expense` | `payroll`。",
          '只输出纯 JSON：`{"entries":[{"month":"2026-12","direction":"expense","amount":"1200.00","currency":"CNY","category":"SaaS订阅","item":"Cloudflare年费","counterparty":"Cloudflare","invoiceStatus":"待补专票","invoiceNumber":""}]}`',
        ].join("\n"),
        messages: [{ role: "user", content: params.text }],
      }),
      signal: params.signal,
    });
    if (!res.ok) return { status: "failed", entries: [], rejected: [] };
    const json = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    const raw = json.content?.find((c) => c.type === "text")?.text ?? "";
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { status: "failed", entries: [], rejected: [] };
    const parsed = JSON.parse(m[0]) as { entries?: unknown[] };
    if (!Array.isArray(parsed.entries)) return { status: "failed", entries: [], rejected: [] };

    const entries: ExtractedLedgerInput[] = [];
    const rejected: string[] = [];

    for (const row of parsed.entries) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const itemLabel = typeof r.item === "string" ? r.item.trim() : "未命名项目";
      const amountCents = parseStrictAmountToCents(r.amount);
      if (amountCents === null) {
        rejected.push(`${itemLabel}(金额不合法)`);
        continue;
      }
      const currency = normalizeCurrency(typeof r.currency === "string" ? r.currency : undefined);
      if (!currency) {
        rejected.push(`${itemLabel}(币种不支持)`);
        continue;
      }
      const month = typeof r.month === "string" ? r.month.trim() : defaultMonth;
      if (!isValidYearMonth(month)) {
        rejected.push(`${itemLabel}(月份不合法)`);
        continue;
      }
      if (r.direction !== "income" && r.direction !== "expense" && r.direction !== "payroll") {
        rejected.push(`${itemLabel}(收支方向不明确)`);
        continue;
      }
      entries.push({
        month,
        direction: r.direction,
        amountCents,
        currency,
        category: typeof r.category === "string" ? r.category : "其他",
        item: itemLabel,
        counterparty: typeof r.counterparty === "string" ? r.counterparty : undefined,
        invoiceStatus: typeof r.invoiceStatus === "string" ? r.invoiceStatus : undefined,
        invoiceNumber:
          typeof r.invoiceNumber === "string" && r.invoiceNumber.trim()
            ? r.invoiceNumber.trim()
            : undefined,
      });
    }
    return entries.length > 0
      ? { status: "ok", entries, rejected }
      : { status: "empty", entries: [], rejected: [] };
  } catch {
    return { status: "failed", entries: [], rejected: [] };
  }
}
