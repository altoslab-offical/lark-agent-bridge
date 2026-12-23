import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface TrendSearchResult {
  text: string;
  sources: string[];
  dataSourceLabel: string;
}

/**
 * Extract unique HTTP/HTTPS URLs from model text and Responses API annotations.
 */
export function normalizeCleanUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const key of Array.from(u.searchParams.keys())) {
      if (/^(utm_|fbclid|gclid|ref_src|s$|t$)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    const cleaned = u.toString().replace(/\/$/, "");
    return cleaned.length > 10 ? cleaned : raw;
  } catch {
    return raw;
  }
}

export function extractUniqueUrls(
  text: string,
  extraUrls: string[] = [],
): string[] {
  const found = new Set<string>();
  for (const u of extraUrls) {
    if (/^https?:\/\//.test(u)) found.add(normalizeCleanUrl(u));
  }
  const matches = text.match(/https?:\/\/[^\s)>"'\]]+/g) ?? [];
  for (const m of matches) {
    const cleaned = m.replace(/[.,;]+$/, "");
    if (cleaned.length > 10) found.add(normalizeCleanUrl(cleaned));
  }
  return Array.from(found).slice(0, 12);
}

async function tryGrokXSearch(params: {
  xaiApiKey: string;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  sinceIso: string;
  nowIso: string;
  signal?: AbortSignal;
}): Promise<TrendSearchResult | null> {
  const model = params.model || "grok-4.7";
  try {
    const res = await fetch("https://api.x.ai/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.xaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        instructions: params.systemPrompt,
        tools: [
          {
            type: "x_search",
            from_date: params.sinceIso.slice(0, 10),
            to_date: params.nowIso.slice(0, 10),
          },
        ],
        max_turns: 4,
        input: [
          `【目前 UTC 時間】${params.nowIso}`,
          `【查詢窗口（過去 24 小時）】${params.sinceIso} 至 ${params.nowIso}`,
          "【資料來源】你正在使用 xAI Grok 原生即時 `x_search`，請直接檢索 X/Twitter 過去 24 小時真實爆紅貼文、高互動帳號與原始連結（若老闆有指定其他主題，請完全依老闆主題檢索）。",
          "",
          params.userPrompt,
        ].join("\n"),
      }),
      signal: params.signal,
    });
    if (!res.ok) {
      console.warn(`[x-trends] Grok x_search returned ${res.status}, falling back`);
      return null;
    }
    const data = (await res.json()) as {
      output?: Array<{
        type?: string;
        content?: Array<{
          type?: string;
          text?: string;
          annotations?: Array<{ type?: string; url?: string }>;
        }>;
      }>;
    };
    const extraUrls: string[] = [];
    const texts: string[] = [];
    for (const item of data.output ?? []) {
      if (item.type !== "message") continue;
      for (const c of item.content ?? []) {
        if (c.type === "output_text" && c.text) texts.push(c.text);
        for (const ann of c.annotations ?? []) {
          if (ann.url) extraUrls.push(ann.url);
        }
      }
    }
    const text = texts.join("\n").trim();
    if (!text) return null;
    return {
      text,
      sources: extractUniqueUrls(text, extraUrls),
      dataSourceLabel: `Grok 原生即時 X 搜尋（${model}｜${params.sinceIso.slice(0, 16)}Z ～ ${params.nowIso.slice(0, 16)}Z）`,
    };
  } catch (err) {
    console.warn(
      "[x-trends] Grok x_search failed, falling back:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

async function tryXreachSearch(query: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "xreach",
      ["search", query, "-n", "12", "--json"],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
    );
    const combined = `${stdout}\n${stderr}`;
    if (/Not authenticated|auth set|auth extract/i.test(combined)) {
      return null;
    }
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed) as unknown;
    const items = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null && "tweets" in parsed
        ? (parsed as { tweets?: unknown[] }).tweets ?? []
        : [];
    if (!Array.isArray(items) || items.length === 0) return null;

    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const recent = items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((t) => {
        const createdRaw = String(t.createdAt ?? t.created_at ?? "");
        const ts = Date.parse(createdRaw);
        const likes = Number(t.likeCount ?? t.likes ?? t.favorite_count ?? 0) || 0;
        const retweets = Number(t.retweetCount ?? t.retweets ?? t.retweet_count ?? 0) || 0;
        const text = String(t.text ?? t.full_text ?? "").replace(/\s+/g, " ").slice(0, 260);
        const author = String(
          t.username ??
            (typeof t.author === "object" && t.author
              ? (t.author as { userName?: string; username?: string }).userName ??
                (t.author as { username?: string }).username
              : "") ??
            "",
        );
        const url = String(
          t.url ?? (t.id && author ? `https://x.com/${author}/status/${t.id}` : ""),
        );
        return { createdRaw, ts, likes, retweets, text, author, url };
      })
      .filter((t) => !Number.isFinite(t.ts) || t.ts >= cutoffMs)
      .sort((a, b) => b.likes + b.retweets * 2 - (a.likes + a.retweets * 2))
      .slice(0, 8);

    if (recent.length === 0) return null;
    return recent
      .map(
        (t, i) =>
          `${i + 1}. @${t.author}（❤${t.likes} / 🔁${t.retweets}｜${t.createdRaw || "時間未標"}）\n   ${t.text}\n   URL: ${t.url}`,
      )
      .join("\n");
  } catch {
    return null;
  }
}

export async function fetchLiveTwitterTopics(params: {
  xaiApiKey?: string;
  grokModel?: string;
  openAiApiKey?: string;
  openAiBaseUrl?: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}): Promise<TrendSearchResult> {
  const nowIso = new Date().toISOString();
  const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Path 1 (Best): Grok native real-time X search (`api.x.ai/v1/responses` + `x_search`)
  if (params.xaiApiKey) {
    const grokRes = await tryGrokXSearch({
      xaiApiKey: params.xaiApiKey,
      model: params.grokModel ?? "grok-4.7",
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      sinceIso,
      nowIso,
      signal: params.signal,
    });
    if (grokRes) return grokRes;
  }

  if (!params.openAiApiKey) {
    throw new Error("目前無可用的 X 搜尋金鑰（XAI_API_KEY 或 OPENAI_API_KEY）。");
  }

  // Path 2: optional local xreach CLI + OpenAI web_search fallback
  const topicKeyword = params.userPrompt
    .replace(/找|幫我|幫|過去|24\s*小時|24h|推特|twitter|熱門|話題|選題|一條龍|做完|交給|文案|配圖|並|的|今天|最近/gi, " ")
    .trim()
    .slice(0, 40);
  const xreachDigest = await tryXreachSearch(topicKeyword || "AI");

  const dataSourceNote = xreachDigest
    ? `xreach 即時推文（${sinceIso.slice(0, 16)}Z ～ ${nowIso.slice(0, 16)}Z）+ OpenAI web_search 交叉驗證`
    : `OpenAI 即時網頁搜尋（含 X/TechTwitter 24h 快照；窗區 ${sinceIso.slice(0, 16)}Z ～ ${nowIso.slice(0, 16)}Z）`;

  const composedInput = [
    `【目前 UTC 時間】${nowIso}`,
    `【預設查詢窗口（過去 24 小時）】${sinceIso} 至 ${nowIso}`,
    xreachDigest
      ? `【xreach 實抓 24h 推文素材（按互動加權排序）】\n${xreachDigest}`
      : "【備註】本機 xreach 尚未登入 X Cookie，請直接使用 web_search 搜尋 X/Twitter（x.com、techtwitter.com 或權威媒體轉引 X 原帖）過去 24 小時最熱門討論，並誠實標註資料來源範圍。",
    "",
    `【老闆/團隊本次需求】\n${params.userPrompt}`,
  ].join("\n");

  const baseUrl = (params.openAiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.openAiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      instructions: params.systemPrompt,
      tools: [{ type: "web_search" }],
      input: composedInput,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI web_search 失敗 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    output?: Array<{
      type?: string;
      content?: Array<{
        type?: string;
        text?: string;
        annotations?: Array<{ type?: string; url?: string }>;
      }>;
    }>;
  };

  const extraUrls: string[] = [];
  const texts: string[] = [];
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text" && c.text) texts.push(c.text);
      for (const ann of c.annotations ?? []) {
        if (ann.url) extraUrls.push(ann.url);
      }
    }
  }

  const text = texts.join("\n").trim() || "(未能取得搜尋結果)";
  return {
    text,
    sources: extractUniqueUrls(text, extraUrls),
    dataSourceLabel: dataSourceNote,
  };
}
