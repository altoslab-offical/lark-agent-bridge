import type { ApprovalManager } from "./approvals.js";
import type { ChatQueue } from "./chat-queue.js";
import {
  extractMessageText,
  getCommandName,
  isBotMentioned,
  parseCommand,
  stripBotMentions,
} from "./commands.js";
import type { AppConfig } from "./config.js";
import {
  buildApprovalCardJson,
  buildHelpCardJson,
  buildStatusCardJson,
  formatInputPreview,
} from "./lark/approval-card.js";
import { checkUserAccess, resolveAllowedWorkDir } from "./security.js";
import { SessionStore } from "./session-store.js";
import type {
  AgentKind,
  AgentRunner,
  ApprovalMode,
  ChatSession,
  DownloadedAttachment,
  IncomingMessage,
  RegionBridgeLike,
  ToolApprovalRequester,
} from "./types.js";

export interface MessageRouterDeps {
  config: AppConfig;
  sessionStore: SessionStore;
  queue: ChatQueue;
  approvals: ApprovalManager;
  claudeRunner: AgentRunner;
  codexRunner: AgentRunner;
}

function appendAttachmentNotes(
  basePrompt: string,
  downloaded: DownloadedAttachment[],
): string {
  if (downloaded.length === 0) return basePrompt;
  const lines = downloaded.map((att) => {
    if (att.localPath) {
      return `- [已下載${att.type === "image" ? "圖片" : "檔案"}：${att.originalName}] 路徑：${att.localPath}`;
    }
    return `- [附件下載失敗：${att.originalName}] ${att.error ?? "未知錯誤"}`;
  });
  const header = basePrompt.trim() ? `${basePrompt.trim()}\n\n` : "";
  return `${header}附件清單：\n${lines.join("\n")}`;
}

export class MessageRouter {
  private readonly config: AppConfig;
  private readonly sessionStore: SessionStore;
  private readonly queue: ChatQueue;
  private readonly approvals: ApprovalManager;
  private readonly claudeRunner: AgentRunner;
  private readonly codexRunner: AgentRunner;

  constructor(deps: MessageRouterDeps) {
    this.config = deps.config;
    this.sessionStore = deps.sessionStore;
    this.queue = deps.queue;
    this.approvals = deps.approvals;
    this.claudeRunner = deps.claudeRunner;
    this.codexRunner = deps.codexRunner;
  }

  private getEffectiveApprovalMode(session: ChatSession): ApprovalMode {
    return session.approvalMode ?? this.config.approvalMode;
  }

  private getRunner(agent: AgentKind): AgentRunner {
    return agent === "claude" ? this.claudeRunner : this.codexRunner;
  }

  private createApprovalRequester(
    bridge: RegionBridgeLike,
    msg: IncomingMessage,
    chatKey: string,
    agent: AgentKind,
    replyToMessageId?: string,
  ): ToolApprovalRequester {
    return async (req) => {
      const { requestId, promise } = this.approvals.requestApproval({
        expectedOpenId: msg.senderOpenId,
        chatKey,
        timeoutMs: this.config.approvalTimeoutMs,
        signal: req.signal,
      });

      const inputPreview = formatInputPreview(req.input);
      const sendTextFallback = async () => {
        await bridge.sendText(
          msg.chatId,
          [
            `⚠️ **權限確認：${agent.toUpperCase()} → \`${req.toolName}\`**`,
            req.summary,
            "```",
            inputPreview,
            "```",
            `請回覆 \`/allow\` 允許，或 \`/deny\` 拒絕（僅限發起人本人；編號：\`${requestId.slice(0, 8)}\`）。`,
          ].join("\n"),
          replyToMessageId,
        );
      };

      if (bridge.supportsInteractiveCards === false) {
        try {
          await sendTextFallback();
        } catch (err) {
          this.approvals.resolveAction({
            requestId,
            operatorOpenId: msg.senderOpenId,
            approved: false,
          });
          return {
            approved: false,
            reason: `無法發送審批提示：${err instanceof Error ? err.message : String(err)}`,
          };
        }
        return promise;
      }

      const cardJson = buildApprovalCardJson({
        requestId,
        agent,
        toolName: req.toolName,
        summary: `${req.summary}（也可回覆 /allow 或 /deny）`,
        inputPreview,
      });

      try {
        await bridge.sendCard(msg.chatId, cardJson, replyToMessageId);
      } catch {
        // Fall back to plain text /allow or /deny prompt if card send fails.
        try {
          await sendTextFallback();
        } catch (err) {
          this.approvals.resolveAction({
            requestId,
            operatorOpenId: msg.senderOpenId,
            approved: false,
          });
          return {
            approved: false,
            reason: `無法發送審批卡片或文字提示：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      return promise;
    };
  }

  async handleIncoming(
    msg: IncomingMessage,
    bridge: RegionBridgeLike,
  ): Promise<void> {
    if (!msg.chatId) return;

    const isGroup = msg.chatType === "group";
    if (
      isGroup &&
      this.config.groupRequireMention &&
      !isBotMentioned(msg, bridge.botOpenId)
    ) {
      return;
    }

    const replyToId = isGroup ? msg.messageId : undefined;
    const extracted =
      msg.normalizedText !== undefined || msg.preExtractedAttachments !== undefined
        ? {
            text: msg.normalizedText ?? "",
            attachments: msg.preExtractedAttachments ?? [],
          }
        : extractMessageText(msg.messageType, msg.rawContent);
    const cleanedText = stripBotMentions(extracted.text, msg.mentions);

    if (!cleanedText && extracted.attachments.length === 0) {
      return;
    }

    const command = parseCommand(cleanedText);
    const commandName = getCommandName(command);
    const access = checkUserAccess(msg.senderOpenId, commandName, this.config);

    if (!access.allowed) {
      await bridge.sendText(
        msg.chatId,
        access.reason ?? "未授權使用此 Bot。",
        replyToId,
      );
      return;
    }

    if (command.type === "whoami") {
      const authorized =
        this.config.allowAllUsers ||
        this.config.allowOpenIds.has(msg.senderOpenId);
      await bridge.sendText(
        msg.chatId,
        [
          `平台：${msg.region}`,
          `open_id / staff_id：${msg.senderOpenId || "(無法取得)"}`,
          `chat_id：${msg.chatId}`,
          `授權狀態：${authorized ? "✅ 已在白名單內" : "⚠️ 尚未加入 ALLOW_OPEN_IDS"}`,
        ].join("\n"),
        replyToId,
      );
      return;
    }

    const sessionScope = bridge.botProfileId ?? msg.botProfileId ?? msg.region;
    const pinnedAgent = bridge.pinnedAgent ?? msg.pinnedAgent;
    const session = this.sessionStore.getOrCreate(
      msg.region,
      msg.chatId,
      {
        agent: pinnedAgent ?? this.config.defaultAgent,
        cwd: this.config.defaultWorkDir,
        approvalMode: this.config.approvalMode,
      },
      sessionScope,
    );
    const chatKey = session.key;
    const effectiveAgent = pinnedAgent ?? session.agent;

    switch (command.type) {
      case "help":
        await bridge.sendCard(msg.chatId, buildHelpCardJson(), replyToId);
        return;

      case "status":
        await bridge.sendCard(
          msg.chatId,
          buildStatusCardJson({
            session,
            pinnedAgent,
            claudeEnabled: this.config.claude.enabled,
            codexEnabled: this.config.codex.enabled,
            defaultClaudeModel: this.config.claude.model,
            defaultCodexModel: this.config.codex.model,
            effectiveMode: this.getEffectiveApprovalMode(session),
            queueLength: this.queue.getQueueLength(chatKey),
            isRunning: this.queue.isRunning(chatKey),
            botName: bridge.botName,
          }),
          replyToId,
        );
        return;

      case "stop": {
        this.approvals.cancelChat(chatKey);
        const result = this.queue.abort(chatKey);
        if (!result.abortedRunning && result.clearedPending === 0) {
          await bridge.sendText(msg.chatId, "目前沒有執行中或排隊中的任務。", replyToId);
        } else {
          await bridge.sendText(
            msg.chatId,
            `🛑 已中止執行中任務：${result.abortedRunning ? "是" : "否"}，清除排隊：${result.clearedPending} 筆。`,
            replyToId,
          );
        }
        return;
      }

      case "allow":
      case "deny": {
        const approved = command.type === "allow";
        const res = command.requestId
          ? this.approvals.resolveAction({
              requestId: command.requestId,
              operatorOpenId: msg.senderOpenId,
              approved,
            })
          : this.approvals.resolveLatestForChat({
              chatKey,
              operatorOpenId: msg.senderOpenId,
              approved,
            });
        if (!res.ok) {
          await bridge.sendText(msg.chatId, `⚠️ ${res.reason}`, replyToId);
          return;
        }
        await bridge.sendText(
          msg.chatId,
          approved ? "✅ 已允許執行。" : "⛔ 已拒絕執行。",
          replyToId,
        );
        return;
      }

      case "new":
        this.sessionStore.resetSessions(chatKey);
        await bridge.sendText(
          msg.chatId,
          "✅ 已重置本對話的 Claude 與 Codex session。",
          replyToId,
        );
        return;

      case "claude": {
        if (pinnedAgent === "codex") {
          await bridge.sendText(
            msg.chatId,
            "我是專職 **Codex** 機器人；要使用 Claude 請直接 `@Claude Bot`！",
            replyToId,
          );
          return;
        }
        if (!this.config.claude.enabled) {
          await bridge.sendText(
            msg.chatId,
            "⚠️ Claude 尚未啟用，請先在 `.env` 填入 `ANTHROPIC_API_KEY`。",
            replyToId,
          );
          return;
        }
        const patch: Partial<ChatSession> = { agent: "claude" };
        if (command.model) patch.claudeModel = command.model;
        const updated = this.sessionStore.update(chatKey, patch) ?? session;
        await bridge.sendText(
          msg.chatId,
          `已切換為 **Claude**（model: ${updated.claudeModel ?? this.config.claude.model ?? "SDK 預設"}，cwd: ${updated.cwd}）`,
          replyToId,
        );
        return;
      }

      case "codex": {
        if (pinnedAgent === "claude") {
          await bridge.sendText(
            msg.chatId,
            "我是專職 **Claude** 機器人；要使用 Codex 請直接 `@Codex Bot`！",
            replyToId,
          );
          return;
        }
        if (!this.config.codex.enabled) {
          await bridge.sendText(
            msg.chatId,
            "⚠️ Codex 尚未啟用，請先在 `.env` 填入 `OPENAI_API_KEY`。",
            replyToId,
          );
          return;
        }
        const patch: Partial<ChatSession> = { agent: "codex" };
        if (command.model) patch.codexModel = command.model;
        const updated = this.sessionStore.update(chatKey, patch) ?? session;
        await bridge.sendText(
          msg.chatId,
          `已切換為 **Codex**（model: ${updated.codexModel ?? this.config.codex.model ?? "SDK 預設"}，cwd: ${updated.cwd}）`,
          replyToId,
        );
        return;
      }

      case "mode": {
        if (!command.mode) {
          await bridge.sendText(
            msg.chatId,
            `無效的權限模式：\`${command.raw ?? ""}\`\n可用選項：\`/mode card\`、\`/mode auto\`、\`/mode readonly\``,
            replyToId,
          );
          return;
        }
        this.sessionStore.update(chatKey, { approvalMode: command.mode });
        const codexNote =
          effectiveAgent === "codex" && command.mode === "card"
            ? "\n（註：Codex SDK 以非互動模式執行，寫入邊界由 `workspace-write` sandbox 控制，無法逐筆跳卡片按鈕。）"
            : "";
        await bridge.sendText(
          msg.chatId,
          `已切換權限模式為：\`${command.mode}\`${codexNote}`,
          replyToId,
        );
        return;
      }

      case "cwd": {
        const resolved = resolveAllowedWorkDir(
          command.path,
          session.cwd,
          this.config.allowedWorkDirs,
        );
        if (!resolved.ok) {
          await bridge.sendText(msg.chatId, `❌ ${resolved.error}`, replyToId);
          return;
        }
        this.sessionStore.update(chatKey, {
          cwd: resolved.resolvedPath,
          claudeSessionId: undefined,
          codexThreadId: undefined,
        });
        await bridge.sendText(
          msg.chatId,
          `✅ 工作目錄已切換為：\`${resolved.resolvedPath}\`\n（已自動重置舊目錄的 session/thread）`,
          replyToId,
        );
        return;
      }

      case "dual": {
        if (!command.prompt) {
          await bridge.sendText(
            msg.chatId,
            "請提供任務內容，例如：`/dual 修正登入 race condition 並補單元測試`",
            replyToId,
          );
          return;
        }
        if (!this.config.claude.enabled || !this.config.codex.enabled) {
          await bridge.sendText(
            msg.chatId,
            "⚠️ `/dual` 需要同時啟用 Claude（`ANTHROPIC_API_KEY`）與 Codex（`OPENAI_API_KEY`）。",
            replyToId,
          );
          return;
        }
        await this.enqueueDualTask(
          bridge,
          msg,
          chatKey,
          command.prompt,
          extracted.attachments,
          replyToId,
        );
        return;
      }

      case "prompt": {
        await this.enqueueSingleTask(
          bridge,
          msg,
          chatKey,
          sessionScope,
          pinnedAgent,
          command.prompt,
          extracted.attachments,
          replyToId,
        );
        return;
      }
    }
  }

  private async enqueueSingleTask(
    bridge: RegionBridgeLike,
    msg: IncomingMessage,
    chatKey: string,
    sessionScope: string,
    pinnedAgent: AgentKind | undefined,
    promptText: string,
    attachments: ReturnType<typeof extractMessageText>["attachments"],
    replyToId?: string,
  ): Promise<void> {
    const downloaded =
      attachments.length > 0
        ? await bridge.downloadAttachments(
            msg,
            attachments,
            this.config.dataDir,
            this.config.maxAttachmentBytes,
          )
        : [];
    const fullPrompt = appendAttachmentNotes(promptText, downloaded);
    if (!fullPrompt.trim()) return;

    const { position, done } = this.queue.enqueue(chatKey, async (signal) => {
      const latestSession =
        this.sessionStore.get(chatKey) ??
        this.sessionStore.getOrCreate(
          msg.region,
          msg.chatId,
          {
            agent: pinnedAgent ?? this.config.defaultAgent,
            cwd: this.config.defaultWorkDir,
            approvalMode: this.config.approvalMode,
          },
          sessionScope,
        );
      const agent = pinnedAgent ?? latestSession.agent;
      const approvalMode = this.getEffectiveApprovalMode(latestSession);
      const card = bridge.createStreamingCard(
        msg.chatId,
        `${agent.toUpperCase()}（${approvalMode}）`,
        replyToId,
      );
      await card.start();

      try {
        const result = await this.getRunner(agent).run({
          session: latestSession,
          prompt: fullPrompt,
          approvalMode,
          signal,
          onUpdate: (text) => card.push(text),
          requestApproval:
            agent === "claude"
              ? this.createApprovalRequester(
                  bridge,
                  msg,
                  chatKey,
                  agent,
                  replyToId,
                )
              : undefined,
        });

        if (result.sessionId) {
          this.sessionStore.update(
            chatKey,
            agent === "claude"
              ? { claudeSessionId: result.sessionId }
              : { codexThreadId: result.sessionId },
          );
        }

        if (result.aborted || signal.aborted) {
          await card.finish(
            `${result.text ? `${result.text}\n\n` : ""}🛑 任務已被 \`/stop\` 中止。`,
            "aborted",
          );
          return;
        }

        await card.finish(result.text || "(無輸出)", "done");
      } catch (err) {
        if (signal.aborted) {
          await card.finish("🛑 任務已被 `/stop` 中止。", "aborted");
          return;
        }
        await card.finish(
          `❌ 執行失敗：\n\`\`\`\n${err instanceof Error ? err.message : String(err)}\n\`\`\``,
          "error",
        );
      }
    });

    if (position > 0) {
      await bridge.sendText(
        msg.chatId,
        `⏳ 前一個任務執行中，已排隊（第 ${position} 順位），可輸入 \`/stop\` 中止。`,
        replyToId,
      );
    }

    await done;
  }

  private async enqueueDualTask(
    bridge: RegionBridgeLike,
    msg: IncomingMessage,
    chatKey: string,
    promptText: string,
    attachments: ReturnType<typeof extractMessageText>["attachments"],
    replyToId?: string,
  ): Promise<void> {
    const downloaded =
      attachments.length > 0
        ? await bridge.downloadAttachments(
            msg,
            attachments,
            this.config.dataDir,
            this.config.maxAttachmentBytes,
          )
        : [];
    const fullPrompt = appendAttachmentNotes(promptText, downloaded);

    const { position, done } = this.queue.enqueue(chatKey, async (signal) => {
      const latestSession =
        this.sessionStore.get(chatKey) ??
        this.sessionStore.getOrCreate(msg.region, msg.chatId, {
          agent: this.config.defaultAgent,
          cwd: this.config.defaultWorkDir,
          approvalMode: this.config.approvalMode,
        });
      const approvalMode = this.getEffectiveApprovalMode(latestSession);
      const card = bridge.createStreamingCard(
        msg.chatId,
        "DUAL：Claude 實作 → Codex 盲審",
        replyToId,
      );
      await card.start();

      try {
        const claudeRes = await this.claudeRunner.run({
          session: latestSession,
          prompt: fullPrompt,
          approvalMode,
          signal,
          onUpdate: (text) => card.push(`### Stage 1 — Claude\n\n${text}`),
          requestApproval: this.createApprovalRequester(
            bridge,
            msg,
            chatKey,
            "claude",
            replyToId,
          ),
        });

        if (claudeRes.sessionId) {
          this.sessionStore.update(chatKey, {
            claudeSessionId: claudeRes.sessionId,
          });
        }

        if (claudeRes.aborted || signal.aborted) {
          await card.finish(
            `### Stage 1 — Claude\n\n${claudeRes.text}\n\n🛑 任務已被 \`/stop\` 中止。`,
            "aborted",
          );
          return;
        }

        const stage1Prefix = `### Stage 1 — Claude\n\n${claudeRes.text}\n\n---\n\n### Stage 2 — Codex Review\n\n`;
        const reviewPrompt = [
          "請對剛才 Claude 完成的改動與目前工作目錄的 `git diff`（若有）進行嚴格獨立的 code review。",
          "重點檢查：邏輯 bug、race condition、安全漏洞、邊界條件與缺漏測試。直接指出問題與具體修改建議，不要客套。",
          "",
          `原始任務：\n${fullPrompt}`,
          "",
          `Claude 回報內容：\n${claudeRes.text}`,
        ].join("\n");

        const refreshedSession = this.sessionStore.get(chatKey) ?? latestSession;
        const codexRes = await this.codexRunner.run({
          session: refreshedSession,
          prompt: reviewPrompt,
          approvalMode: "readonly",
          signal,
          onUpdate: (text) => card.push(`${stage1Prefix}${text}`),
        });

        if (codexRes.sessionId) {
          this.sessionStore.update(chatKey, {
            codexThreadId: codexRes.sessionId,
          });
        }

        if (codexRes.aborted || signal.aborted) {
          await card.finish(
            `${stage1Prefix}${codexRes.text}\n\n🛑 審查已被 \`/stop\` 中止。`,
            "aborted",
          );
          return;
        }

        await card.finish(`${stage1Prefix}${codexRes.text}`, "done");
      } catch (err) {
        if (signal.aborted) {
          await card.finish("🛑 `/dual` 任務已被 `/stop` 中止。", "aborted");
          return;
        }
        await card.finish(
          `❌ \`/dual\` 執行失敗：\n\`\`\`\n${err instanceof Error ? err.message : String(err)}\n\`\`\``,
          "error",
        );
      }
    });

    if (position > 0) {
      await bridge.sendText(
        msg.chatId,
        `⏳ 前一個任務執行中，\`/dual\` 已排隊（第 ${position} 順位），可輸入 \`/stop\` 中止。`,
        replyToId,
      );
    }

    await done;
  }
}
