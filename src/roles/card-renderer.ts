import type { RoleKey } from "./types.js";

export interface RoleCardButton {
  label: string;
  action: "approve" | "shorten" | "image" | "detail" | "schedule_hint" | "draft_email" | "shoot_pack";
  style?: "primary" | "default" | "danger";
}

export type CardVerdictStatus = "normal" | "pass" | "revise" | "blocked" | "skip" | "duplicate";

export interface RoleCardOptions {
  title: string;
  subtitle?: string;
  markdown: string;
  color?: "blue" | "wathet" | "turquoise" | "green" | "yellow" | "orange" | "red" | "carmine" | "violet" | "purple" | "indigo" | "grey";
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
 * Default one-tap executive buttons per role.
 * Hides `定稿` / `确认已核` automatically on `blocked`, `revise`, `skip`, or `duplicate` states.
 */
export function getDefaultRoleButtons(
  roleKey: RoleKey,
  hasArchive: boolean,
  simplified = true,
  verdictStatus: CardVerdictStatus = "normal",
): RoleCardButton[] {
  const list: RoleCardButton[] = [];
  const allowApprove =
    verdictStatus !== "blocked" &&
    verdictStatus !== "revise" &&
    verdictStatus !== "skip" &&
    verdictStatus !== "duplicate";

  if (roleKey === "copywriter" || roleKey === "qa-director") {
    if (allowApprove) {
      list.push({ label: "定稿", action: "approve", style: "primary" });
    }
    list.push({ label: simplified ? "改短一点" : "改短一點", action: "shorten" });
    if (roleKey === "copywriter" && allowApprove) {
      list.push({ label: simplified ? "出配图" : "出配圖", action: "image" });
    }
  } else if (roleKey === "patrol-humor" || roleKey === "auto-reply") {
    if (allowApprove) {
      list.push({ label: "定稿 A", action: "approve", style: "primary" });
      list.push({ label: simplified ? "改短一点" : "改短一點", action: "shorten" });
    }
  } else if (roleKey === "youtube-script") {
    if (allowApprove) {
      list.push({ label: simplified ? "定稿开拍包" : "定稿開拍包", action: "shoot_pack", style: "primary" });
    }
    list.push({ label: simplified ? "改短一点" : "改短一點", action: "shorten" });
  } else if (roleKey === "legal-counsel") {
    list.push({ label: "起草修改信", action: "draft_email", style: "primary" });
    list.push({ label: simplified ? "改简短点" : "改簡短點", action: "shorten" });
  } else if (roleKey === "accountant") {
    if (allowApprove) {
      list.push({ label: simplified ? "确认已核" : "確認已核", action: "approve", style: "primary" });
    }
  }
  if (hasArchive) {
    list.push({ label: "看完整版", action: "detail" });
  }
  return list.slice(0, 4);
}
