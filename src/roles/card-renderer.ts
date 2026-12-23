import { ROLE_REGISTRY, type LarkHeaderColor, type RoleButtonAction } from "./registry.js";
import type { RoleKey } from "./types.js";

export interface RoleCardButton {
  label: string;
  action: RoleButtonAction;
  style?: "primary" | "default" | "danger";
}

export type CardVerdictStatus = "normal" | "pass" | "revise" | "blocked" | "skip" | "duplicate";

export interface RoleCardOptions {
  title: string;
  subtitle?: string;
  markdown: string;
  color?: LarkHeaderColor;
  roleKey?: RoleKey;
  jobId?: string;
  footerNote?: string;
  buttons?: RoleCardButton[];
  simplified?: boolean;
  verdictStatus?: CardVerdictStatus;
  disableHighlightStrip?: boolean;
}

const SIMPLIFIED_MARKERS_RE = /[这那们会说来发账报销税务规则记得简短点发给你审合同请确认帮里后视频信息质量默认支持链接图信]/;
const TRADITIONAL_MARKERS_RE = /[這那們會說來發帳報銷稅務規則記得簡短點發給你審合同請確認幫裡裏後影片資訊品質預設支援連結圖]/;

/**
 * Defaults to **Simplified Chinese** (Mainland executive target audience).
 * Switches to Traditional Chinese ONLY when the boss clearly writes Traditional markers.
 */
export function isSimplifiedChinese(text?: string): boolean {
  if (!text) return true;
  const sMatches = text.match(new RegExp(SIMPLIFIED_MARKERS_RE.source, "g"))?.length ?? 0;
  const tMatches = text.match(new RegExp(TRADITIONAL_MARKERS_RE.source, "g"))?.length ?? 0;
  return tMatches <= sMatches;
}

/**
 * Clean Markdown so mobile Lark/Feishu/DingTalk cards never render broken `###` headings.
 */
export function normalizeExecutiveMarkdown(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, "**$1**")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function detectVerdictBanner(
  markdown: string,
  status?: CardVerdictStatus,
): { banner: string; rest: string; bg: "green-50" | "yellow-50" | "red-50" | "blue-50" | "grey-50" } | null {
  const lines = markdown.trim().split(/\r?\n/);
  const first = lines[0]?.trim() ?? "";
  if (!first || first.length > 140) return null;

  let bg: "green-50" | "yellow-50" | "red-50" | "blue-50" | "grey-50" | null = null;
  if (status === "blocked" || status === "skip") bg = "red-50";
  else if (status === "revise" || status === "duplicate") bg = "yellow-50";
  else if (status === "pass") bg = "green-50";
  else if (/^(?:🟢|✅)/.test(first)) bg = "green-50";
  else if (/^(?:🟡|⚠️)/.test(first)) bg = "yellow-50";
  else if (/^(?:🔴|🚨)/.test(first)) bg = "red-50";
  else if (/^(?:\*\*)?(?:结论|結論|总结|總結|Top\s*1|今日首推|总额|總額|实发总额|實發總額|核心切角|今日最关键信号|今日最關鍵信號)/.test(first)) {
    bg = "blue-50";
  }

  if (!bg) return null;
  return {
    banner: first,
    rest: lines.slice(1).join("\n").trim(),
    bg,
  };
}

/**
 * Builds an elevated Lark / Feishu Interactive Card **Schema 2.0** JSON payload.
 * Uses strictly compliant `element_id` (`btn_${idx}` — matches `^[a-zA-Z][a-zA-Z0-9_]{0,19}$`).
 */
export function buildLarkSchema2Card(opts: RoleCardOptions): Record<string, unknown> {
  const cleanMd = normalizeExecutiveMarkdown(opts.markdown);
  const elements: Array<Record<string, unknown>> = [];

  const verdict = !opts.disableHighlightStrip
    ? detectVerdictBanner(cleanMd, opts.verdictStatus)
    : null;
  if (verdict) {
    elements.push({
      tag: "column_set",
      flex_mode: "none",
      background_style: verdict.bg,
      horizontal_spacing: "small",
      columns: [
        {
          tag: "column",
          width: "weighted",
          weight: 1,
          padding: "8px 10px 8px 10px",
          elements: [
            {
              tag: "markdown",
              content: verdict.banner,
            },
          ],
        },
      ],
    });
    if (verdict.rest) {
      elements.push({
        tag: "markdown",
        content: verdict.rest,
      });
    }
  } else {
    elements.push({
      tag: "markdown",
      content: cleanMd,
    });
  }

  if (opts.footerNote?.trim()) {
    elements.push({
      tag: "markdown",
      content: `<font color='grey'>${opts.footerNote.trim()}</font>`,
    });
  }

  if (opts.buttons && opts.buttons.length > 0 && opts.roleKey) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "column_set",
      flex_mode: "none",
      horizontal_spacing: "small",
      columns: opts.buttons.slice(0, 4).map((btn, idx) => ({
        tag: "column",
        width: "auto",
        elements: [
          {
            tag: "button",
            // Strictly compliant with Lark/Feishu Schema 2.0: letters/digits/underscore, <= 20 chars
            element_id: `btn_${idx}`,
            text: { tag: "plain_text", content: btn.label },
            type: btn.style ?? "default",
            behaviors: [
              {
                type: "callback",
                value: {
                  action: "role_quick_action",
                  quick_action: btn.action,
                  role_key: opts.roleKey,
                  job_id: opts.jobId ?? "",
                },
              },
            ],
          },
        ],
      })),
    });
  }

  return {
    schema: "2.0",
    config: {
      update_multi: true,
    },
    header: {
      title: {
        tag: "plain_text",
        content: opts.title,
      },
      ...(opts.subtitle
        ? {
            subtitle: {
              tag: "plain_text",
              content: opts.subtitle,
            },
          }
        : {}),
      template: opts.color ?? "blue",
    },
    body: {
      padding: "12px 14px 12px 14px",
      elements,
    },
  };
}

/**
 * Clean lightweight progress card patched in-place into the final result card.
 */
export function buildProgressCard(params: {
  title: string;
  subtitle?: string;
  statusText: string;
  color?: RoleCardOptions["color"];
}): Record<string, unknown> {
  return buildLarkSchema2Card({
    title: params.title,
    subtitle: params.subtitle,
    markdown: `⏳ ${params.statusText}`,
    color: params.color ?? "grey",
    disableHighlightStrip: true,
  });
}

/**
 * Default one-tap executive buttons derived directly from `ROLE_REGISTRY`.
 * Automatically hides unsafe actions (`hideWhenUnsafe`) on `blocked`, `revise`, `skip`, or `duplicate`.
 */
export function getDefaultRoleButtons(
  roleKey: RoleKey,
  hasArchive: boolean,
  simplified = true,
  verdictStatus: CardVerdictStatus = "normal",
): RoleCardButton[] {
  const isUnsafe =
    verdictStatus === "blocked" ||
    verdictStatus === "revise" ||
    verdictStatus === "skip" ||
    verdictStatus === "duplicate";
  const presets = ROLE_REGISTRY[roleKey]?.buttons ?? [];
  const list: RoleCardButton[] = [];
  for (const preset of presets) {
    if (isUnsafe && preset.hideWhenUnsafe) continue;
    list.push({
      label: simplified ? preset.labelZhCn : preset.labelZhTw,
      action: preset.action,
      style: preset.style,
    });
  }
  if (hasArchive) {
    list.push({ label: "看完整版", action: "detail" });
  }
  return list.slice(0, 4);
}
