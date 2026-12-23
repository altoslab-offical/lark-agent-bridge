import dns from "node:dns/promises";
import net from "node:net";
import { normalizeCleanUrl } from "./x-trends.js";

const MAX_URLS_PER_TURN = 3;
const MAX_FETCH_BYTES = 2 * 1024 * 1024;
const MAX_PAGE_CHARS = 5000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export interface FetchedPage {
  url: string;
  ok: boolean;
  title?: string;
  text: string;
  via?: "direct" | "jina-reader";
  errorReason?: string;
}

export interface WebSearchResult {
  text: string;
  sources: string[];
  dataSourceLabel: string;
}

export interface AutonomousWebContext {
  contextBlock: string;
  sources: string[];
  dataSourceLabel?: string;
}

const WEB_SEARCH_CUE_RE =
  /(查一下|查一查|搜一下|搜一搜|去查|去搜|帮我查|帮我搜|幫我查|幫我搜|查证|查證|核实|核實|验证|驗證|官网|官網|最新|近期|刚刚|剛剛|今天|昨天|本周|本月|202\d|新闻|新聞|公告|动态|動態|发布|發布|汇率|匯率|利率|政策|法规|法規|法条|法條|税率|稅率|社保基数|公积金|公積金|竞品|競品|价格|價格|报价|報價|收费|收費|市值|股价|股價|融资|融資|背景|资料|資料|出处|出處|来源|來源|数据|數據|报告|報告|市场|市場|行情|公开|公開|联网|聯網|爬虫|爬蟲|网页|網頁|网站|網站|扒一下|抓一下)/i;

function isPrivateOrLocalIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (net.isIPv4(normalized)) {
    const [a, b] = normalized.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (normalized === "::1" || normalized === "::") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA
    if (normalized.startsWith("fe80")) return true; // link-local
    if (normalized.startsWith("::ffff:")) {
      return isPrivateOrLocalIp(normalized.slice("::ffff:".length));
    }
    return false;
  }
  return true;
}

/**
 * Validates that a URL is HTTP/HTTPS and resolves strictly to public IP space (SSRF guard).
 */
export async function validatePublicUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅支持 http/https 网址");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("拒绝访问本机或内网地址");
  }
  if (net.isIP(host)) {
    if (isPrivateOrLocalIp(host)) {
      throw new Error("拒绝访问内网或保留 IP");
    }
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (resolved.length === 0) {
    throw new Error("域名无法解析");
  }
  for (const record of resolved) {
    if (isPrivateOrLocalIp(record.address)) {
      throw new Error("域名指向内网或保留 IP，已拒绝访问");
    }
  }
  return parsed;
}

export function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>()"'\]】」，。；！？]+/g) ?? [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, "");
    if (cleaned.length > 10) seen.add(cleaned);
    if (seen.size >= MAX_URLS_PER_TURN) break;
  }
  return Array.from(seen);
}

export function needsAutonomousWebSearch(text: string): boolean {
  if (!text || text.trim().length < 4) return false;
  return WEB_SEARCH_CUE_RE.test(text);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

function htmlToReadableText(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, " ").trim()).slice(0, 120)
    : undefined;
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return { title, text };
}

async function readResponseWithCap(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))));
      void reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function looksBlockedOrCaptcha(status: number, body: string): string | null {
  if (status === 401) return "需要登录认证 (401)";
  if (status === 403) return "站点拒绝访问或存在权限/风控拦截 (403)";
  if (status === 404) return "页面不存在 (404)";
  if (status === 429) return "请求频率受限 (429)";
  if (status >= 400) return `HTTP ${status}`;
  if (/(cf-turnstile|captcha|verify you are human|人机验证|请先登录|log in to continue)/i.test(body.slice(0, 2500)) && body.length < 4000) {
    return "遇到登录墙或人机验证，未绕过";
  }
  return null;
}

/**
 * Crawls a public web page safely (SSRF guard + redirect validation + size cap).
 * Falls back to Jina Reader (`https://r.jina.ai/<url>`) for JS-rendered SPAs when direct HTML is sparse.
 * Never bypasses login walls, paywalls, or CAPTCHAs — returns an honest `errorReason`.
 */
export async function fetchWebPage(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<FetchedPage> {
  let currentUrl: URL;
  try {
    currentUrl = await validatePublicUrl(rawUrl);
  } catch (err) {
    return {
      url: rawUrl,
      ok: false,
      text: "",
      errorReason: err instanceof Error ? err.message : "网址不合法",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    let target = currentUrl.toString();
    let directBlockReason: string | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await validatePublicUrl(target);
      const res = await fetch(target, {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
          Accept: "text/html,text/plain,application/json,application/xhtml+xml",
        },
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) break;
        target = new URL(loc, target).toString();
        continue;
      }

      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (
        contentType &&
        !contentType.includes("text/") &&
        !contentType.includes("json") &&
        !contentType.includes("xml") &&
        !contentType.includes("html")
      ) {
        return {
          url: rawUrl,
          ok: false,
          text: "",
          errorReason: `非文本资源 (${contentType.split(";")[0]})`,
        };
      }

      const body = await readResponseWithCap(res, MAX_FETCH_BYTES);
      directBlockReason = looksBlockedOrCaptcha(res.status, body);
      if (!directBlockReason) {
        const parsed = contentType.includes("html")
          ? htmlToReadableText(body)
          : { title: undefined, text: body.trim() };
        if (parsed.text.length >= 160) {
          return {
            url: target,
            ok: true,
            title: parsed.title,
            text: parsed.text.slice(0, MAX_PAGE_CHARS),
            via: "direct",
          };
        }
      }
      break;
    }

    // Do not try reader proxy if target explicitly hit login wall / 401 / CAPTCHA.
    if (directBlockReason && /(401|登录墙|人机验证|404)/.test(directBlockReason)) {
      return {
        url: rawUrl,
        ok: false,
        text: "",
        errorReason: directBlockReason,
      };
    }

    // Fallback: Jina Reader for JS-rendered SPAs / thin HTML shells.
    try {
      const readerRes = await fetch(`https://r.jina.ai/${encodeURI(target)}`, {
        method: "GET",
        headers: { Accept: "text/plain" },
        signal: controller.signal,
      });
      if (readerRes.ok) {
        const md = (await readResponseWithCap(readerRes, MAX_FETCH_BYTES)).trim();
        const blockCheck = looksBlockedOrCaptcha(readerRes.status, md);
        if (!blockCheck && md.length >= 120) {
          return {
            url: target,
            ok: true,
            text: md.slice(0, MAX_PAGE_CHARS),
            via: "jina-reader",
          };
        }
      }
    } catch {
      // Fall through to honest error report
    }

    return {
      url: rawUrl,
      ok: false,
      text: "",
      errorReason: directBlockReason ?? "网页正文为空或需 JS 登录态才能读取",
    };
  } catch (err) {
    return {
      url: rawUrl,
      ok: false,
      text: "",
      errorReason:
        err instanceof Error && err.name === "AbortError"
          ? "打开网页超时"
          : err instanceof Error
            ? err.message
            : "网络请求失败",
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Autonomous live web search via OpenAI Responses API (`web_search`) —
 * available to ALL roles (including Claude-backed legal, copywriter, YouTube, QA).
 */
export async function runLiveWebSearch(params: {
  openAiApiKey: string;
  openAiBaseUrl?: string;
  model?: string;
  query: string;
  signal?: AbortSignal;
}): Promise<WebSearchResult | null> {
  const baseUrl = (params.openAiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = params.model || "gpt-6.2-sol";
  const nowIso = new Date().toISOString();

  try {
    const res = await fetch(`${baseUrl}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.openAiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        instructions: [
          "你是后台实时联网查证助手。只输出查到的客观事实、关键数字、日期、政策/条款依据与真实 URL。",
          `当前 UTC 时间：${nowIso}。`,
          "硬规则：查不到的就直说未查到，严禁编造数字或假链接；简洁条列（不超过 350 字），附真实来源 URL。",
        ].join("\n"),
        tools: [{ type: "web_search" }],
        input: `请联网核实与检索以下任务所需的公开事实和最新依据：\n${params.query.slice(0, 1200)}`,
      }),
      signal: params.signal,
    });
    if (!res.ok) return null;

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
    const texts: string[] = [];
    const urls = new Set<string>();
    for (const item of data.output ?? []) {
      if (item.type !== "message") continue;
      for (const c of item.content ?? []) {
        if (c.type === "output_text" && c.text) texts.push(c.text);
        for (const ann of c.annotations ?? []) {
          if (ann.url && /^https?:\/\//.test(ann.url)) urls.add(normalizeCleanUrl(ann.url));
        }
      }
    }
    const text = texts.join("\n").trim();
    if (!text) return null;
    for (const u of extractUrlsFromText(text)) urls.add(normalizeCleanUrl(u));
    return {
      text: text.slice(0, 3500),
      sources: Array.from(urls).slice(0, 10),
      dataSourceLabel: `实时联网检索（${model} web_search）`,
    };
  } catch {
    return null;
  }
}

/**
 * Automatically fetches any URLs inside the boss prompt AND runs live web search
 * when the prompt needs external real-world facts (zero extra latency on offline tasks).
 */
export async function gatherAutonomousWebContext(params: {
  prompt: string;
  bossBrief: string;
  openAiApiKey?: string;
  openAiBaseUrl?: string;
  skipSearch?: boolean;
  signal?: AbortSignal;
}): Promise<AutonomousWebContext> {
  const combined = `${params.bossBrief}\n${params.prompt}`;
  const urls = extractUrlsFromText(combined);
  const sections: string[] = [];
  const sources = new Set<string>();
  const labels: string[] = [];

  if (urls.length > 0) {
    const pages = await Promise.all(urls.map((u) => fetchWebPage(u, params.signal)));
    const pageLines: string[] = ["【系统已自动打开并抓取的网页内容】"];
    let okCount = 0;
    for (const p of pages) {
      if (p.ok) {
        okCount += 1;
        sources.add(p.url);
        pageLines.push(
          `--- 网页：${p.url}${p.title ? `｜标题：${p.title}` : ""}（抓取方式：${p.via}）---\n${p.text}`,
        );
      } else {
        pageLines.push(
          `--- 网页：${p.url}｜⚠️ 打开失败：${p.errorReason}（仅此时才可请老板截图或转发正文）---`,
        );
      }
    }
    sections.push(pageLines.join("\n"));
    if (okCount > 0) labels.push(`已抓 ${okCount} 个网页`);
  }

  const shouldSearch =
    !params.skipSearch &&
    Boolean(params.openAiApiKey) &&
    needsAutonomousWebSearch(combined);

  if (shouldSearch && params.openAiApiKey) {
    const searchRes = await runLiveWebSearch({
      openAiApiKey: params.openAiApiKey,
      openAiBaseUrl: params.openAiBaseUrl,
      query: params.prompt,
      signal: params.signal,
    });
    if (searchRes) {
      searchRes.sources.forEach((u) => sources.add(u));
      sections.push(
        `【系统已自动联网查证的公开事实与来源（请直接引用真实链接，绝不推给老板自己去查）】\n${searchRes.text}`,
      );
      labels.push(searchRes.dataSourceLabel);
    }
  }

  return {
    contextBlock: sections.join("\n\n"),
    sources: Array.from(sources).slice(0, 12),
    dataSourceLabel: labels.length > 0 ? labels.join(" · ") : undefined,
  };
}
