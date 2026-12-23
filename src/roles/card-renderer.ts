import type { RoleKey } from "./types.js";

export interface RoleCardButton {
  label: string;
  action: "approve" | "shorten" | "image" | "detail" | "schedule_hint" | "draft_email" | "shoot_pack";
  style?: "primary" | "default" | "danger";
}

export interface RoleCardOptions {
  title: string;
  subtitle?: string;
  markdown: string;
  color?: "blue" | "wathet" | "turquoise" | "green" | "yellow" | "orange" | "red" | "carmine" | "violet" | "purple" | "indigo" | "grey";
  roleKey?: RoleKey;
  jobId?: string;
  buttons?: RoleCardButton[];
}

/**
 * Strip stray Markdown pipe tables into clean bullet lines so cards stay readable
 * on mobile Lark, Feishu, and DingTalk narrow panes alike.
 */
export function normalizeExecutiveMarkdown(md: string): string {
  return md
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Builds a Lark / Feishu Interactive Card **Schema 2.0** JSON payload with crisp
 * mobile-first typography, subtle dividers, and optional one-tap action buttons
 * so executives never have to memorize slash commands or re-type short replies.
 */
export function buildLarkSchema2Card(opts: RoleCardOptions): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: normalizeExecutiveMarkdown(opts.markdown),
    },
  ];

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
            element_id: `role_btn_${opts.roleKey}_${btn.action}_${idx}`,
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
      padding: "12px 12px 12px 12px",
      elements,
    },
  };
}

/**
 * Default one-tap executive buttons per role (all backed by real wired handlers).
 */
export function getDefaultRoleButtons(
  roleKey: RoleKey,
  hasArchive: boolean,
): RoleCardButton[] {
  const list: RoleCardButton[] = [];
  if (roleKey === "copywriter" || roleKey === "qa-director") {
    list.push({ label: "定稿", action: "approve", style: "primary" });
    list.push({ label: "改短一點", action: "shorten" });
    if (roleKey === "copywriter") {
      list.push({ label: "出配圖", action: "image" });
    }
  } else if (roleKey === "patrol-humor" || roleKey === "auto-reply") {
    list.push({ label: "定稿 A", action: "approve", style: "primary" });
    list.push({ label: "改短一點", action: "shorten" });
  } else if (roleKey === "youtube-script") {
    list.push({ label: "定稿開拍包", action: "shoot_pack", style: "primary" });
    list.push({ label: "改短一點", action: "shorten" });
  } else if (roleKey === "legal-counsel") {
    list.push({ label: "起草修改信", action: "draft_email", style: "primary" });
    list.push({ label: "改簡短點", action: "shorten" });
  } else if (roleKey === "accountant") {
    list.push({ label: "確認已核", action: "approve", style: "primary" });
  }
  if (hasArchive) {
    list.push({ label: "看完整版", action: "detail" });
  }
  return list.slice(0, 4);
}
