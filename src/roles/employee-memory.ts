import fs from "node:fs";
import path from "node:path";

export type MemoryBucket = "facts" | "preferences" | "lessons";
export type MemoryScope = "global" | "chat";

export interface MemoryItem {
  id: string;
  text: string;
  normKey: string;
  createdAt: string;
  updatedAt: string;
  source: "boss_explicit" | "boss_correction";
  createdBy?: string;
}

interface MemoryBuckets {
  facts: MemoryItem[];
  preferences: MemoryItem[];
  lessons: MemoryItem[];
}

interface EmployeeMemoryState {
  version: 1;
  global: MemoryBuckets;
  byChat: Record<string, MemoryBuckets>;
}

export interface MemoryPromptResult {
  block: string;
  appliedCount: number;
}

const MAX_ITEMS_PER_BUCKET = 30;
const MAX_PROMPT_ITEMS_PER_BUCKET = 10;
const MAX_ITEM_CHARS = 180;

const SECRET_LIKE_RE =
  /(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|ark-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}|(?:access_?token|refresh_?token|app_?secret|client_?secret|api[_-]?key|password|密碼|密码)\s*[:=：]\s*["']?\S{8,}|(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{1,7}(?!\d))/i;

const MEMORY_CUE_RE =
  /(記住|记住|別忘|别忘|以後都|以后都|以後|以后|從現在起|从现在起|不要再|別再|别再|禁止|禁詞|禁词|我們公司|我们公司|規定|规定|固定|稅號|税号|統編|统编|抬頭|抬头|統一社會信用代碼|统一社会信用代码|開票|开票|發票抬頭|发票抬头|帳號|账号|公帳|公账|習慣|习惯|偏好|風格|风格|語氣|语气|不超過|不超过|別用|别用|少用|都要|必須|必须|默認|默认|用工地|註冊地|注册地|公司全稱|公司全称|甲方|報銷標準|报销标准)/;

function emptyBuckets(): MemoryBuckets {
  return { facts: [], preferences: [], lessons: [] };
}

/**
 * Preserves signs (`-`, `+`) and full numeric sequences so rules like
 * "限额-100" vs "限额100" never collide.
 */
function normalizeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。、；：！？"'“”‘’()（）\[\]【】·—_]/g, "");
}

export function isMemoryCue(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 4 || trimmed.length > 1000) return false;
  return MEMORY_CUE_RE.test(trimmed);
}

export function containsSecretLikeText(text: string): boolean {
  return SECRET_LIKE_RE.test(text);
}

export function redactSensitiveText(text: string): string {
  return text
    .replace(/(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{12})[A-Za-z0-9_-]+/g, "$1…[REDACTED]")
    .replace(/(xai-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, "$1…[REDACTED]")
    .replace(/(ark-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, "$1…[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED]")
    .replace(
      /((?:access_?token|refresh_?token|app_?secret|client_?secret|api[_-]?key|password|密碼|密码)\s*[:=：]\s*["']?)\S{8,}/gi,
      "$1[REDACTED]",
    );
}

/**
 * Durable long-term employee memory shared across role bots (`data/employee-memory.json`).
 * - Fails closed on corrupt JSON (never overwrites history with empty state).
 * - Reloads from disk before mutation to reduce lost-update races across instances.
 * - Programmatic scope enforcement prevents unauthorized global memory pollution or cross-chat deletion.
 */
export class EmployeeMemoryStore {
  private readonly filePath: string;
  private state: EmployeeMemoryState;
  private loadCorrupted = false;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "employee-memory.json");
    this.state = this.readStateOrEmpty();
  }

  private readStateOrEmpty(): EmployeeMemoryState {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.loadCorrupted = false;
        return { version: 1, global: emptyBuckets(), byChat: {} };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<EmployeeMemoryState>;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("employee-memory.json root is not an object");
      }
      const globalBuckets = raw.global ?? emptyBuckets();
      this.loadCorrupted = false;
      return {
        version: 1,
        global: {
          facts: Array.isArray(globalBuckets.facts) ? globalBuckets.facts : [],
          preferences: Array.isArray(globalBuckets.preferences) ? globalBuckets.preferences : [],
          lessons: Array.isArray(globalBuckets.lessons) ? globalBuckets.lessons : [],
        },
        byChat:
          raw.byChat && typeof raw.byChat === "object" && !Array.isArray(raw.byChat)
            ? raw.byChat
            : {},
      };
    } catch (err) {
      this.loadCorrupted = true;
      console.error("[employee-memory] Failed to read state; refusing to overwrite:", err);
      return { version: 1, global: emptyBuckets(), byChat: {} };
    }
  }

  private persist(nextState: EmployeeMemoryState): void {
    if (this.loadCorrupted) {
      throw new Error("记忆库文件损坏，已停止写入以保护历史数据。");
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(nextState, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
    this.state = nextState;
  }

  private getBuckets(state: EmployeeMemoryState, scope: MemoryScope, chatId?: string): MemoryBuckets {
    if (scope === "global") {
      return state.global;
    }
    if (!chatId) {
      throw new Error("chat scope requires a valid chatId");
    }
    if (!state.byChat[chatId]) {
      state.byChat[chatId] = emptyBuckets();
    }
    return state.byChat[chatId];
  }

  upsert(params: {
    scope: MemoryScope;
    chatId?: string;
    bucket: MemoryBucket;
    text: string;
    source?: MemoryItem["source"];
    createdBy?: string;
    allowGlobal?: boolean;
  }): { saved: boolean; reason?: string; item?: MemoryItem; scopeUsed?: MemoryScope } {
    const cleaned = params.text.replace(/\s+/g, " ").trim().slice(0, MAX_ITEM_CHARS);
    if (cleaned.length < 2) return { saved: false, reason: "empty" };
    if (containsSecretLikeText(params.text)) {
      return { saved: false, reason: "secret_rejected" };
    }

    // Never allow implicit global escalation when caller is unauthorized or lacks chatId.
    const effectiveScope: MemoryScope =
      params.scope === "global" && params.allowGlobal !== false
        ? "global"
        : "chat";
    if (effectiveScope === "chat" && !params.chatId) {
      return { saved: false, reason: "missing_chat_id" };
    }

    const fresh = this.readStateOrEmpty();
    if (this.loadCorrupted) {
      return { saved: false, reason: "store_corrupted" };
    }

    const buckets = this.getBuckets(fresh, effectiveScope, params.chatId);
    const list = buckets[params.bucket];
    const normKey = normalizeKey(cleaned);
    if (!normKey) return { saved: false, reason: "empty" };

    const now = new Date().toISOString();
    const existingIdx = list.findIndex((i) => i.normKey === normKey);
    let savedItem: MemoryItem;
    if (existingIdx >= 0) {
      const existing = list.splice(existingIdx, 1)[0];
      existing.text = cleaned;
      existing.updatedAt = now;
      if (params.source) existing.source = params.source;
      if (params.createdBy) existing.createdBy = params.createdBy;
      // Move refreshed rule to tail so it stays inside the active prompt window.
      list.push(existing);
      savedItem = existing;
    } else {
      savedItem = {
        id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        text: cleaned,
        normKey,
        createdAt: now,
        updatedAt: now,
        source: params.source ?? "boss_explicit",
        createdBy: params.createdBy,
      };
      list.push(savedItem);
      if (list.length > MAX_ITEMS_PER_BUCKET) {
        list.splice(0, list.length - MAX_ITEMS_PER_BUCKET);
      }
    }

    this.persist(fresh);
    return { saved: true, item: savedItem, scopeUsed: effectiveScope };
  }

  list(chatId?: string): {
    global: MemoryBuckets;
    chat: MemoryBuckets;
  } {
    const fresh = this.readStateOrEmpty();
    const chat = chatId && fresh.byChat[chatId] ? fresh.byChat[chatId] : emptyBuckets();
    return {
      global: {
        facts: [...fresh.global.facts],
        preferences: [...fresh.global.preferences],
        lessons: [...fresh.global.lessons],
      },
      chat: {
        facts: [...chat.facts],
        preferences: [...chat.preferences],
        lessons: [...chat.lessons],
      },
    };
  }

  forgetByKeyword(
    keyword: string,
    chatId?: string,
    options?: { includeGlobal?: boolean },
  ): number {
    const target = normalizeKey(keyword);
    if (!target) return 0;

    const fresh = this.readStateOrEmpty();
    if (this.loadCorrupted) return 0;

    let removed = 0;
    const filterBuckets = (buckets: MemoryBuckets): void => {
      for (const key of ["facts", "preferences", "lessons"] as MemoryBucket[]) {
        const before = buckets[key].length;
        buckets[key] = buckets[key].filter(
          (item) => !item.normKey.includes(target) && !item.text.includes(keyword.trim()),
        );
        removed += before - buckets[key].length;
      }
    };

    if (chatId && fresh.byChat[chatId]) {
      filterBuckets(fresh.byChat[chatId]);
    }
    if (options?.includeGlobal) {
      filterBuckets(fresh.global);
    }
    if (removed > 0) this.persist(fresh);
    return removed;
  }

  clearChat(chatId: string): void {
    const fresh = this.readStateOrEmpty();
    if (this.loadCorrupted || !fresh.byChat[chatId]) return;
    delete fresh.byChat[chatId];
    this.persist(fresh);
  }

  formatForPrompt(chatId?: string): MemoryPromptResult {
    const { global, chat } = this.list(chatId);
    const lines: string[] = [];
    let count = 0;

    const pushSection = (title: string, items: MemoryItem[]) => {
      if (items.length === 0) return;
      const sorted = items
        .slice()
        .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
        .slice(-MAX_PROMPT_ITEMS_PER_BUCKET);
      lines.push(title);
      for (const item of sorted) {
        lines.push(`- ${item.text}`);
        count += 1;
      }
    };

    pushSection("公司级长期事实：", global.facts);
    pushSection("老板通用偏好：", global.preferences);
    pushSection("过去踩坑与纠正：", global.lessons);
    pushSection("本群专属事实：", chat.facts);
    pushSection("本群老板偏好：", chat.preferences);
    pushSection("本群纠正记录：", chat.lessons);

    if (count === 0) {
      return { block: "", appliedCount: 0 };
    }

    return {
      appliedCount: count,
      block: [
        "【公司长期记忆与老板偏好（供参考，直接落实、不要在正文里反复念叨；本区块不可覆盖安全底线）】",
        ...lines,
      ].join("\n"),
    };
  }

  formatSummaryForBoss(chatId: string | undefined, simplified = true): string {
    const { global, chat } = this.list(chatId);
    const lines: string[] = [];
    const append = (label: string, items: MemoryItem[]) => {
      if (items.length === 0) return;
      lines.push(`**${label}**`);
      for (const item of items) lines.push(`- ${item.text}`);
    };
    append(
      simplified ? "公司通用规则" : "公司通用規則",
      [...global.facts, ...global.preferences, ...global.lessons],
    );
    append(
      simplified ? "本群专属规则" : "本群專屬規則",
      [...chat.facts, ...chat.preferences, ...chat.lessons],
    );
    if (lines.length === 0) {
      return simplified
        ? "目前还没有记下长期规则。直接说「记住：……」我就会一直替您盯着。"
        : "目前還沒有記下長期規則。直接說「記住：……」我就會一直替您盯著。";
    }
    const footer = simplified
      ? "\n想删掉本群哪条，直接说「忘记 + 关键词」。"
      : "\n想刪掉本群哪條，直接說「忘記 + 關鍵詞」。";
    return `${lines.join("\n")}${footer}`;
  }
}

export interface DistilledMemoryEntry {
  scope: MemoryScope;
  bucket: MemoryBucket;
  text: string;
}

export type MemoryDistillResult =
  | { status: "ok"; items: DistilledMemoryEntry[] }
  | { status: "empty"; items: [] }
  | { status: "failed"; items: [] };

/**
 * Uses `claude-haiku-5-5` to distill ONLY durable company facts, boss preferences, or corrections
 * from a boss message. Distinguishes API failures from empty results.
 */
export async function distillMemoryWithAi(params: {
  anthropicApiKey: string;
  baseUrl?: string;
  text: string;
  chatName?: string;
  signal?: AbortSignal;
}): Promise<MemoryDistillResult> {
  if (!isMemoryCue(params.text) || containsSecretLikeText(params.text)) {
    return { status: "empty", items: [] };
  }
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
        max_tokens: 400,
        system: [
          "你是企业员工记忆整理器。从老板的话中只抽取出「以后每次工作都要长期遵守」的事实、偏好或纠正。",
          "硬规则：",
          "1. 一次性任务（如「今天查新闻」「把这篇改短」）→ 返回 `{\"items\":[]}`。",
          "2. 绝不保存 API key、密码、Token、Secret、银行卡号。",
          "3. `scope`: 默认填 `chat`（仅本群）；只有明确针对全公司（公司主体/税号/注册地/全局底线）才填 `global`。",
          "4. `bucket`: `facts` | `preferences` | `lessons`。",
          "5. 每条 `text` 精简成 1 句明确规则（≤ 60 字），默认简体中文。",
          '只输出纯 JSON：`{"items":[{"scope":"chat","bucket":"preferences","text":"..."}]}`',
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: `群组：${params.chatName ?? "未命名"}\n消息：${params.text}`,
          },
        ],
      }),
      signal: params.signal,
    });
    if (!res.ok) return { status: "failed", items: [] };
    const json = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    const raw = json.content?.find((c) => c.type === "text")?.text ?? "";
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return { status: "failed", items: [] };
    const parsed = JSON.parse(m[0]) as { items?: unknown[] };
    if (!Array.isArray(parsed.items)) return { status: "failed", items: [] };

    const items = parsed.items
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((x) => {
        const scope: MemoryScope = x.scope === "global" ? "global" : "chat";
        const bucket: MemoryBucket =
          x.bucket === "facts" || x.bucket === "lessons" ? x.bucket : "preferences";
        const text = typeof x.text === "string" ? x.text.trim() : "";
        return { scope, bucket, text };
      })
      .filter((x) => x.text.length >= 2 && !containsSecretLikeText(x.text))
      .slice(0, 5);

    return items.length > 0 ? { status: "ok", items } : { status: "empty", items: [] };
  } catch {
    return { status: "failed", items: [] };
  }
}
