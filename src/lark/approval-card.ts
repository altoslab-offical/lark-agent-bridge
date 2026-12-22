import type { AgentKind, ApprovalMode, ChatSession } from "../types.js";

export function formatInputPreview(input: Record<string, unknown>, maxLen = 900): string {
  if (typeof input.command === "string") {
    const cmd = input.command;
    return cmd.length > maxLen ? `${cmd.slice(0, maxLen)}\n...(已截斷)` : cmd;
  }
  const raw = JSON.stringify(input, null, 2);
  return raw.length > maxLen ? `${raw.slice(0, maxLen)}\n...(已截斷)` : raw;
}

export function buildApprovalCardJson(params: {
  requestId: string;
  agent: AgentKind;
  toolName: string;
  summary: string;
  inputPreview: string;
}): Record<string, unknown> {
  return {
    schema: "2.0",
    config: {
      summary: {
        content: `等待確認：${params.agent.toUpperCase()} 請求執行 ${params.toolName}`,
      },
    },
    header: {
      template: "orange",
      title: {
        tag: "plain_text",
        content: `⚠️ 權限確認：${params.agent.toUpperCase()} → ${params.toolName}`,
      },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: `**動作摘要**：${params.summary}\n\n\`\`\`\n${params.inputPreview}\n\`\`\``,
        },
        {
          tag: "column_set",
          flex_mode: "none",
          horizontal_spacing: "default",
          columns: [
            {
              tag: "column",
              width: "auto",
              elements: [
                {
                  tag: "button",
                  text: { tag: "plain_text", content: "✅ 允許執行" },
                  type: "primary",
                  behaviors: [
                    {
                      type: "callback",
                      value: {
                        action: "tool_approval",
                        request_id: params.requestId,
                        decision: "allow",
                      },
                    },
                  ],
                },
              ],
            },
            {
              tag: "column",
              width: "auto",
              elements: [
                {
                  tag: "button",
                  text: { tag: "plain_text", content: "⛔ 拒絕" },
                  type: "danger",
                  behaviors: [
                    {
                      type: "callback",
                      value: {
                        action: "tool_approval",
                        request_id: params.requestId,
                        decision: "deny",
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

export function buildApprovalResolvedCardJson(params: {
  approved: boolean;
  operatorOpenId: string;
  toolName?: string;
}): Record<string, unknown> {
  const title = params.approved
    ? `✅ 已允許執行${params.toolName ? `（${params.toolName}）` : ""}`
    : `⛔ 已拒絕執行${params.toolName ? `（${params.toolName}）` : ""}`;
  return {
    schema: "2.0",
    config: {
      summary: { content: title },
    },
    header: {
      template: params.approved ? "green" : "grey",
      title: {
        tag: "plain_text",
        content: title,
      },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: `操作者：\`${params.operatorOpenId || "unknown"}\`\n時間：\`${new Date().toISOString()}\``,
        },
      ],
    },
  };
}

export function buildHelpCardJson(): Record<string, unknown> {
  const lines = [
    "**指令一覽**",
    "- `/claude [model]` — 切換為 Claude Agent（可選指定 model）",
    "- `/codex [model]` — 切換為 OpenAI Codex Agent（可選指定 model）",
    "- `/dual <任務>` — Claude 實作 → Codex 盲審 git diff 雙模型管線",
    "- `/cwd <路徑>` — 切換工作目錄（受 `ALLOWED_WORK_DIRS` 限制）",
    "- `/mode <card|auto|readonly>` — 切換權限模式",
    "  - `card`：寫檔/執行指令前送卡片按鈕確認（預設，最安全）",
    "  - `auto`：自動放行工作區內操作（仍攔截毀滅性指令）",
    "  - `readonly`：僅讀檔與分析，禁止修改或執行破壞性操作",
    "- `/new` — 重置本對話的 Claude / Codex session",
    "- `/stop` — 中止目前執行中任務並清空排隊",
    "- `/allow` / `/deny` — 以文字指令允許或拒絕待審批動作（釘釘無卡片模板時通用）",
    "- `/status` — 查看目前引擎、模型、目錄、權限與 queue 狀態",
    "- `/whoami` — 顯示你的 `open_id` / `staff_id` 與 `chat_id`（初始設定用）",
    "",
    "直接傳文字、圖片或檔案即可交給目前選中的 Agent 處理；群組需 `@Bot`（除非關閉 `GROUP_REQUIRE_MENTION`）。",
  ];
  return {
    schema: "2.0",
    config: { summary: { content: "Lark Agent Bridge 指令說明" } },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "📖 Lark Agent Bridge 使用說明" },
    },
    body: {
      elements: [{ tag: "markdown", content: lines.join("\n") }],
    },
  };
}

export function buildStatusCardJson(params: {
  session: ChatSession;
  pinnedAgent?: AgentKind;
  claudeEnabled: boolean;
  codexEnabled: boolean;
  defaultClaudeModel?: string;
  defaultCodexModel?: string;
  effectiveMode: ApprovalMode;
  queueLength: number;
  isRunning: boolean;
  botName?: string;
}): Record<string, unknown> {
  const { session } = params;
  const activeEngine = params.pinnedAgent ?? session.agent;
  const engineLabel = params.pinnedAgent
    ? `**${activeEngine.toUpperCase()}**（專職機器人）`
    : `**${activeEngine.toUpperCase()}**`;
  const lines = [
    `- **平台 / Chat**：\`${session.region}\` / \`${session.chatId}\``,
    `- **目前引擎**：${engineLabel}`,
    `- **可用引擎**：Claude ${params.claudeEnabled ? "✅" : "⚪"} ｜ Codex ${params.codexEnabled ? "✅" : "⚪"}`,
    `- **Claude Model**：\`${session.claudeModel ?? params.defaultClaudeModel ?? "SDK 預設"}\``,
    `- **Codex Model**：\`${session.codexModel ?? params.defaultCodexModel ?? "SDK 預設"}\``,
    `- **權限模式**：\`${params.effectiveMode}\``,
    `- **工作目錄**：\`${session.cwd}\``,
    `- **Claude Session**：\`${session.claudeSessionId ?? "(尚未建立)"}\``,
    `- **Codex Thread**：\`${session.codexThreadId ?? "(尚未建立)"}\``,
    `- **任務佇列**：${params.isRunning ? "執行中" : "閒置"}（排隊 ${params.queueLength} 筆）`,
  ];
  return {
    schema: "2.0",
    config: { summary: { content: "目前 Bot 狀態" } },
    header: {
      template: "indigo",
      title: {
        tag: "plain_text",
        content: `⚙️ Bot 狀態${params.botName ? ` — ${params.botName}` : ""}`,
      },
    },
    body: {
      elements: [{ tag: "markdown", content: lines.join("\n") }],
    },
  };
}
