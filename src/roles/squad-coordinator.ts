import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config.js";
import type { MessageDeduplicator } from "../dedup.js";
import type { ApprovalManager } from "../approvals.js";
import { RegionBridge } from "../lark/region-bridge.js";
import {
  extractMessageText,
  isBotMentioned,
  stripBotMentions,
} from "../commands.js";
import { checkUserAccess } from "../security.js";
import {
  detectBossIntent,
  parseNaturalScheduleWithAi,
} from "./boss-intents.js";
import {
  buildLarkSchema2Card,
  buildProgressCard,
  type CardVerdictStatus,
  getDefaultRoleButtons,
  isSimplifiedChinese,
} from "./card-renderer.js";
import { ChatContextMemory } from "./chat-memory.js";
import {
  distillMemoryWithAi,
  EmployeeMemoryStore,
  isMemoryCue,
  redactSensitiveText,
} from "./employee-memory.js";
import {
  buildPipelineContextSummary,
  HandoffOrchestrator,
} from "./handoff-bus.js";
import {
  currentYearMonth,
  extractLedgerEntriesWithAi,
  hasAccountingAmountCue,
  LedgerStore,
} from "./ledger-store.js";
import {
  getEffectiveRosterMembers,
  GroupPmOrchestrator,
} from "./pm-orchestrator.js";
import {
  getRoleCardColor,
  ROLE_REGISTRY,
} from "./registry.js";
import {
  detectChannelContext,
  getTwitterRoleDefinitions,
  loadLarkRoleBotCredentials,
} from "./role-config.js";
import { RoleRunner } from "./role-runner.js";
import { ScheduleStore, type SchedulePlatform } from "./scheduler.js";
import type {
  ChannelContext,
  HandoffJobContext,
  RoleDefinition,
  RoleKey,
} from "./types.js";

const CHANNEL_TO_PLATFORM: Record<ChannelContext, SchedulePlatform> = {
  twitter: "x",
  overseas: "x",
  threads: "threads",
  xhs: "xhs",
  youtube: "youtube",
  douyin: "douyin",
  accounting: "x",
  legal: "x",
};

const SHORT_FOLLOWUP_RE =
  /^(拍|开拍|開拍|发|發|发\s*[ABC]|發\s*[ABC]|选\s*[ABC]|選\s*[ABC]|要\s*[ABC]|出图|出圖|配图|配圖|画图|畫圖|改短|简短点|簡短點|改短一点|改短一點|短一点|短一點|换简体|換簡體|转简体|轉簡體|改简体|改簡體|简体|簡體|繁体|繁體|写信|寫信|帮写信|幫寫信|起草修改信|停|算了|取消排程|取消排期|有啥排期|有哪些排期|看完整版|展开明细|展開明細|本月账本|本月帳本|查账|查帳|撤销上一笔|撤銷上一筆|ok|OK|行|好|可以|过了|過了|定稿|核准)$/i;

export interface SquadCoordinatorOptions {
  config: AppConfig;
  dedup: MessageDeduplicator;
  approvals: ApprovalManager;
}

/**
 * Full executive multi-bot coordinator:
 * - Lark/Feishu Interactive Card **Schema 2.0** with clickable one-tap action buttons
 * - Shared rolling group memory (`data/chat-memory.json`) + `im.v1.message.list` merge
 * - Anti-AI-Slop auto-rewrite (`src/roles/anti-ai-lint.ts`) inside `RoleRunner`
 * - Smart follow-up routing (`拍`, `發 A`, `寫信`, `出圖`, `改短`, `換簡體`) even WITHOUT re-`@`ing
 * - Compact 1-2 line handoff receipts for intermediate pipeline hops (zero spam)
 */
export class TwitterSquadCoordinator {
  private readonly roles: Record<RoleKey, RoleDefinition>;
  private readonly runner: RoleRunner;
  private readonly schedules: ScheduleStore;
  private readonly memory: ChatContextMemory;
  private readonly employeeMemory: EmployeeMemoryStore;
  private readonly ledger: LedgerStore;
  private readonly bridges = new Map<RoleKey, RegionBridge>();
  private readonly orchestrator: HandoffOrchestrator;
  private readonly activeJobs = new Set<string>();
  private readonly lastJobByChat = new Map<
    string,
    { jobId: string; chatId: string; archivePath: string; lastText: string; roleKey: RoleKey }
  >();
  private readonly jobsById = new Map<
    string,
    { jobId: string; chatId: string; archivePath: string; lastText: string; roleKey: RoleKey }
  >();
  private readonly lastActiveBotByChat = new Map<
    string,
    { roleKey: RoleKey; messageTs: number; botMessageId?: string }
  >();
  private readonly progressMsgByJob = new Map<
    string,
    { messageId: string; ownerBridge: RegionBridge; chatId: string }
  >();
  private readonly ledgerSnapshotByJob = new Map<string, string>();
  private readonly ledgerDuplicateByJob = new Map<string, boolean>();
  private readonly attachmentsByJob = new Map<string, string[]>();
  private readonly simplifiedByJob = new Map<string, boolean>();
  private readonly memoryCountByJob = new Map<string, number>();
  private readonly chatContextCache = new Map<string, ChannelContext>();
  private readonly chatContextFile: string;
  private readonly abortByJob = new Map<string, AbortController>();
  private readonly activeJobIdsByChat = new Map<string, Set<string>>();
  private scheduleTimer?: NodeJS.Timeout;

  constructor(private readonly options: SquadCoordinatorOptions) {
    this.roles = getTwitterRoleDefinitions();
    this.runner = new RoleRunner(options.config);
    this.schedules = new ScheduleStore(options.config.dataDir);
    this.memory = new ChatContextMemory(options.config.dataDir, 24);
    this.employeeMemory = new EmployeeMemoryStore(options.config.dataDir);
    this.ledger = new LedgerStore(options.config.dataDir);
    this.chatContextFile = path.join(options.config.dataDir, "chat-contexts.json");
    this.loadChatContexts();

    this.orchestrator = new HandoffOrchestrator({
      roles: this.roles,
      getOpenId: (roleKey) => this.bridges.get(roleKey)?.botOpenId,
      executeRole: async (role, prompt, job, isFinalQaRound) => {
        const transcriptContext = buildPipelineContextSummary(job);
        const controller = this.abortByJob.get(job.jobId);
        const bridge = this.bridges.get(role.key) ?? this.getFallbackBridge();
        const chatHistory = await this.buildGroupHistoryContext(job.chatId, bridge);
        const mem = this.employeeMemory.formatForPrompt(job.chatId);
        this.memoryCountByJob.set(job.jobId, mem.appliedCount);
        const ledgerSnapshot =
          role.key === "accountant"
            ? this.ledgerSnapshotByJob.get(job.jobId) ??
              this.ledger.formatSnapshotForPrompt(currentYearMonth(), [], job.chatId)
            : undefined;
        const generatedImagePaths = job.history
          .map((h) => h.generatedImagePath)
          .filter((p): p is string => Boolean(p));
        const attachmentPaths = this.attachmentsByJob.get(job.jobId) ?? [];
        return this.runner.execute({
          role,
          prompt,
          bossBrief: job.bossBrief,
          channelContext: job.channelContext,
          chatName: job.chatName,
          chatHistory,
          memoryContext: mem.block,
          memoryAppliedCount: mem.appliedCount,
          ledgerSnapshot,
          transcriptContext,
          attachmentPaths,
          generatedImagePaths,
          isFinalQaRound,
          signal: controller?.signal,
        });
      },
      publishRoleMessage: async (role, result, visibleText, job, meta) => {
        const bridge = this.bridges.get(role.key) ?? this.getFallbackBridge();
        if (!bridge) return;
        if (this.abortByJob.get(job.jobId)?.signal.aborted) return;

        const archivePath = this.archiveJobStep(job, role, result.cleanText, result.modelUsed);
        const jobMeta = {
          jobId: job.jobId,
          chatId: job.chatId,
          archivePath,
          lastText: result.cleanText,
          roleKey: role.key,
        };
        this.lastJobByChat.set(job.chatId, jobMeta);
        this.jobsById.set(job.jobId, jobMeta);
        this.lastActiveBotByChat.set(job.chatId, {
          roleKey: role.key,
          messageTs: Date.now(),
        });

        this.memory.record(job.chatId, {
          senderType: "bot",
          senderName: role.displayName,
          text: redactSensitiveText(result.cleanText),
          imagePath: result.generatedImagePath,
        });

        if (meta?.isCompactReceipt) {
          const progressInfo = this.progressMsgByJob.get(job.jobId);
          if (progressInfo && progressInfo.chatId === job.chatId) {
            await progressInfo.ownerBridge.patchCard(
              progressInfo.messageId,
              buildProgressCard({
                title: role.displayName,
                subtitle: job.chatName,
                statusText: visibleText,
                color: getRoleCardColor(role.key),
              }),
            );
          } else {
            await bridge.sendText(job.chatId, visibleText, job.originMessageId);
          }
          if (result.generatedImagePath) {
            await bridge.sendImage(
              job.chatId,
              result.generatedImagePath,
              job.originMessageId,
            );
          }
          return;
        }

        const simplified = this.simplifiedByJob.get(job.jobId) ?? true;
        const isRevise = result.directive.kind === "revise";
        const isBlocked = result.directive.kind === "blocked";
        const isDuplicate =
          role.key === "accountant" && Boolean(this.ledgerDuplicateByJob.get(job.jobId));
        const isSkip =
          (role.key === "patrol-humor" || role.key === "auto-reply") &&
          /^(?:🔴|不建议海巡|先别硬回)/.test(visibleText.trim());
        const verdictStatus: CardVerdictStatus = isBlocked
          ? "blocked"
          : isRevise
            ? "revise"
            : isDuplicate
              ? "duplicate"
              : isSkip
                ? "skip"
                : role.key === "qa-director"
                  ? "pass"
                  : "normal";

        const header =
          isBlocked
            ? simplified
              ? `🔴 ${role.displayName}（已拦停待确认）`
              : `🔴 ${role.displayName}（已攔停待確認）`
            : role.key === "qa-director"
              ? isRevise
                ? simplified
                  ? "⚠️ 需退回修改 / 人工复核"
                  : "⚠️ 需退回修改 / 人工覆核"
                : simplified
                  ? "✅ 总编最终交付（可直接拍板）"
                  : "✅ 總編最終交付（可直接拍板）"
              : role.displayName;
        const cardColor = isBlocked || isSkip
          ? "red"
          : isRevise
            ? "orange"
            : isDuplicate
              ? "yellow"
              : getRoleCardColor(role.key);
        const appliedMem = this.memoryCountByJob.get(job.jobId) ?? 0;
        const footerParts: string[] = [];
        if (result.dataSourceLabel) {
          footerParts.push(
            simplified ? `来源：${result.dataSourceLabel}` : `來源：${result.dataSourceLabel}`,
          );
        }
        if (appliedMem > 0) {
          footerParts.push(
            simplified
              ? `已参考公司 ${appliedMem} 条相关规则`
              : `已參考公司 ${appliedMem} 條相關規則`,
          );
        }
        const footerNote = footerParts.length > 0 ? footerParts.join(" · ") : undefined;
        const buttons = getDefaultRoleButtons(
          role.key,
          job.history.length > 1,
          simplified,
          verdictStatus,
        );

        const cardJson = buildLarkSchema2Card({
          title: header,
          subtitle: job.chatName,
          markdown: visibleText,
          color: cardColor,
          roleKey: role.key,
          jobId: job.jobId,
          footerNote,
          buttons,
          simplified,
          verdictStatus,
        });

        const progressInfo = this.progressMsgByJob.get(job.jobId);
        let delivered = false;
        // Patch ONLY with the exact bridge identity that originally created the progress card!
        if (progressInfo && progressInfo.chatId === job.chatId) {
          delivered = await progressInfo.ownerBridge.patchCard(
            progressInfo.messageId,
            cardJson,
          );
          if (delivered) {
            this.progressMsgByJob.delete(job.jobId);
          } else {
            delivered = await progressInfo.ownerBridge.patchCard(
              progressInfo.messageId,
              buildLarkSchema2Card({
                title: header,
                subtitle: job.chatName,
                markdown: visibleText,
                color: cardColor,
                roleKey: role.key,
                jobId: job.jobId,
                footerNote,
                buttons,
                simplified,
                verdictStatus,
                disableHighlightStrip: true,
              }),
            );
            if (delivered) this.progressMsgByJob.delete(job.jobId);
          }
        }

        if (!delivered) {
          try {
            await bridge.sendCard(job.chatId, cardJson, job.originMessageId);
          } catch {
            // Safe fallback if a tenant/client rejects Schema 2.0 banner styles or buttons
            await bridge.sendCard(
              job.chatId,
              buildLarkSchema2Card({
                title: header,
                markdown: visibleText,
                color: cardColor,
                footerNote,
                disableHighlightStrip: true,
              }),
              job.originMessageId,
            );
          }
        }

        if (result.generatedImagePath) {
          await bridge.sendImage(
            job.chatId,
            result.generatedImagePath,
            job.originMessageId,
          );
        }
        if (result.generatedVideoPath) {
          await bridge.sendFile(
            job.chatId,
            result.generatedVideoPath,
            job.originMessageId,
          );
        }
      },
      notifySystem: async (text, job) => {
        const bridge = this.getFallbackBridge();
        if (!bridge) return;
        await bridge.sendText(job.chatId, text, job.originMessageId);
      },
    });
  }

  private loadChatContexts(): void {
    try {
      if (!fs.existsSync(this.chatContextFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.chatContextFile, "utf8")) as Record<
        string,
        ChannelContext
      >;
      for (const [k, v] of Object.entries(parsed)) {
        this.chatContextCache.set(k, v);
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  private saveChatContext(chatId: string, ctx: ChannelContext): void {
    this.chatContextCache.set(chatId, ctx);
    try {
      fs.mkdirSync(path.dirname(this.chatContextFile), { recursive: true });
      const obj = Object.fromEntries(this.chatContextCache.entries());
      fs.writeFileSync(this.chatContextFile, JSON.stringify(obj, null, 2), "utf8");
    } catch {
      // Non-fatal
    }
  }

  private async buildGroupHistoryContext(
    chatId: string,
    bridge?: RegionBridge,
  ): Promise<string> {
    // Prefer full remote group history (includes non-@ messages & pre-restart history)
    // when `im:message.group_msg` / `im:chat:readonly` are active, falling back to local memory.
    if (bridge) {
      const remote = await bridge.getRecentChatHistory(chatId, 20);
      if (remote.length > 0) {
        return remote
          .map(
            (m) =>
              `${m.timeLabel ? `${m.timeLabel} ` : ""}${m.senderType === "bot" ? "[同事機器人]" : "[老闆/成員]"}: ${m.text}`,
          )
          .join("\n");
      }
    }
    return this.memory.formatTranscript(chatId, 16);
  }

  private archiveJobStep(
    job: HandoffJobContext,
    role: RoleDefinition,
    cleanText: string,
    modelUsed: string,
  ): string {
    const jobsDir = path.join(this.options.config.dataDir, "jobs");
    fs.mkdirSync(jobsDir, { recursive: true });
    const filePath = path.join(jobsDir, `${job.jobId}.md`);
    const entry = `\n\n## ${role.displayName}（${modelUsed}）\n${cleanText}\n`;
    fs.appendFileSync(filePath, entry, "utf8");
    return filePath;
  }

  private getFallbackBridge(): RegionBridge | undefined {
    return this.bridges.values().next().value;
  }

  getMountedRoleNames(): string[] {
    return Array.from(this.bridges.keys()).map(
      (k) => `${k}(${this.roles[k].displayName})`,
    );
  }

  async start(): Promise<void> {
    const creds = loadLarkRoleBotCredentials();
    if (creds.length === 0) return;

    for (const c of creds) {
      const role = this.roles[c.roleKey];
      const bridge = new RegionBridge({
        region: "lark",
        botProfileId: `lark:role:${c.roleKey}`,
        appId: c.appId,
        appSecret: c.appSecret,
        dedup: this.options.dedup,
        approvals: this.options.approvals,
        streamFlushMs: this.options.config.streamFlushMs,
        onMessage: async (msg, activeBridge) => {
          await this.handleIncoming(role, msg, activeBridge as RegionBridge);
        },
        onQuickAction: async (p) => this.handleQuickAction(p),
      });
      this.bridges.set(c.roleKey, bridge);
      await bridge.start();
    }

    this.scheduleTimer = setInterval(() => {
      void this.flushDueSchedules();
    }, 60_000);
    this.scheduleTimer.unref?.();
  }

  private async handleQuickAction(params: {
    action: string;
    roleKey: string;
    jobId: string;
    operatorOpenId: string;
    chatId: string;
    messageId: string;
    bridge: RegionBridge;
  }): Promise<{ toast: string; type?: "success" | "info" | "warning" }> {
    const access = checkUserAccess(params.operatorOpenId, null, this.options.config);
    if (!access.allowed) {
      return { toast: "无操作权限", type: "warning" };
    }
    const { chatId, bridge, action } = params;

    if (action === "detail") {
      const target =
        (params.jobId ? this.jobsById.get(params.jobId) : undefined) ??
        this.lastJobByChat.get(chatId);
      if (!target || target.chatId !== chatId || !fs.existsSync(target.archivePath)) {
        return { toast: "暂无该任务的完整记录", type: "info" };
      }
      const full = fs.readFileSync(target.archivePath, "utf8").trim();
      const snippet =
        full.length > 3600
          ? `…（前段已略，以下为最终交付内容）\n\n${full.slice(-3400)}`
          : full;
      void bridge.sendCard(
        chatId,
        buildLarkSchema2Card({
          title: "完整工作记录（最终版优先）",
          markdown: snippet,
          color: "grey",
          disableHighlightStrip: true,
        }),
        params.messageId,
      );
      return { toast: "好的老板，正在展开…", type: "success" };
    }

    if (action === "approve") {
      const meta = ROLE_REGISTRY[params.roleKey as RoleKey];
      const replyText =
        meta?.approveReply.zhCn ??
        "好的老板，这版定稿了！要定闹钟提醒发，直接跟我说「明早 9 点提醒我发」就行。";
      void bridge.sendText(chatId, replyText, params.messageId);
      return {
        toast: meta?.approveToast.zhCn ?? "已定稿",
        type: "success",
      };
    }

    const sourceJob = params.jobId ? this.jobsById.get(params.jobId) : undefined;
    const sourceContext =
      sourceJob && sourceJob.chatId === chatId
        ? `\n\n【指定上一版原稿（请只基于此版本操作）】\n${sourceJob.lastText.slice(0, 2400)}`
        : "";
    const roleMap: Record<string, { role: RoleKey; prompt: string; toast: string }> = {
      shorten: {
        role: (params.roleKey as RoleKey) in this.roles ? (params.roleKey as RoleKey) : "copywriter",
        prompt: `好的，按老板要求把上一条回复改短一半，只留最核心结论和能直接用的内容，默认简体中文。${sourceContext}`,
        toast: "好的老板，马上改短…",
      },
      image: {
        role: "visual-designer",
        prompt: `请根据以下文案直接生成一张高质感配图上传。${sourceContext}`,
        toast: "好的老板，马上出图…",
      },
      draft_email: {
        role: "legal-counsel",
        prompt: `请根据以下合同审查的风险点，直接起草一封简短得体、能直接复制发给对方的修改沟通函。${sourceContext}`,
        toast: "好的老板，马上起草修改函…",
      },
      shoot_pack: {
        role: "youtube-script",
        prompt: `老板确认要开拍资料包！请把以下脚本整理成可直接开拍的执行包：逐镜 Seedance 2.6 英文视频 Prompt、配乐 BPM/情绪规格、与 .srt 字幕草稿。${sourceContext}`,
        toast: "好的老板，马上出开拍包…",
      },
    };

    const chosen = roleMap[action];
    if (!chosen) return { toast: "操作已收到", type: "info" };

    if (this.activeJobs.has(`${chatId}:${chosen.role}`)) {
      return { toast: "正在忙上一件，稍后再点", type: "warning" };
    }

    void this.runRoleJob({
      role: this.roles[chosen.role],
      chatId,
      senderOpenId: params.operatorOpenId,
      replyToId: params.messageId,
      prompt: chosen.prompt,
      autoPipeline: false,
      bridge: this.bridges.get(chosen.role) ?? bridge,
      simplified: true,
    });
    return { toast: chosen.toast, type: "success" };
  }

  private async flushDueSchedules(): Promise<void> {
    const due = this.schedules.getDue();
    if (due.length === 0) return;
    const bridge = this.getFallbackBridge();
    if (!bridge) return;

    for (const item of due) {
      try {
        await bridge.sendCard(
          item.chatId,
          buildLarkSchema2Card({
            title: `⏰ 该发了｜${item.title}`,
            markdown: `${item.body}\n\n老板，内容都给您备好了，看没问题直接复制发出就行。`,
            color: "blue",
          }),
        );
        if (item.mediaPath) {
          await bridge.sendImage(item.chatId, item.mediaPath);
        }
        this.schedules.markStatus(item.id, "notified");
      } catch (err) {
        console.error(`[scheduler] failed to notify ${item.id}:`, err);
      }
    }
  }

  stop(): void {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = undefined;
    }
    for (const c of this.abortByJob.values()) c.abort();
    for (const bridge of this.bridges.values()) {
      try {
        void (bridge as { stop?: () => void }).stop?.();
      } catch {
        // Ignore disconnect errors on shutdown.
      }
    }
  }

  private async handleIncoming(
    role: RoleDefinition,
    msg: import("../types.js").IncomingMessage,
    bridge: RegionBridge,
  ): Promise<void> {
    if (!msg.chatId) return;
    const isGroup = msg.chatType === "group";

    const extracted = extractMessageText(msg.messageType, msg.rawContent);
    const cleaned = stripBotMentions(extracted.text, msg.mentions).trim();
    const hasAttachments = extracted.attachments.length > 0;
    if (!cleaned && !hasAttachments) return;

    const replyToId = isGroup ? msg.messageId : undefined;

    if (cleaned === "/whoami") {
      await bridge.sendText(
        msg.chatId,
        `chat_id：${msg.chatId}\nopen_id：${msg.senderOpenId || "(无法取得)"}`,
        replyToId,
      );
      return;
    }

    // Authorize sender BEFORE recording memory or mutating any ledger state!
    const access = checkUserAccess(msg.senderOpenId, null, this.options.config);
    if (!access.allowed) {
      if (!isGroup || !this.options.config.groupRequireMention || isBotMentioned(msg, bridge.botOpenId)) {
        await bridge.sendText(msg.chatId, access.reason ?? "您尚未开通此助理权限。", replyToId);
      }
      return;
    }

    // Redact secret-like strings before writing into shared group memory.
    if (cleaned) {
      const safeCleaned = redactSensitiveText(cleaned);
      const recent = this.memory.getRecent(msg.chatId, 3);
      const alreadyRecorded = recent.some(
        (entry) => entry.senderType === "user" && entry.text === safeCleaned.slice(0, 1200),
      );
      if (!alreadyRecorded) {
        this.memory.record(msg.chatId, {
          senderType: "user",
          senderName: "老板/授权成员",
          text: safeCleaned,
        });
      }
    }

    const explicitlyMentioned = !isGroup || !this.options.config.groupRequireMention || isBotMentioned(msg, bridge.botOpenId);
    const intent = detectBossIntent(cleaned);

    // Unified follow-up gate: allow natural boss follow-ups WITHOUT forcing re-`@`
    // when the bot just replied within the last 10 minutes!
    if (!explicitlyMentioned) {
      const lastBot = this.lastActiveBotByChat.get(msg.chatId);
      const isRecent = lastBot && Date.now() - lastBot.messageTs < 10 * 60 * 1000;
      const isTargetBot = lastBot && lastBot.roleKey === role.key;
      const isShortAction = SHORT_FOLLOWUP_RE.test(cleaned);
      const isNonTaskIntent = intent.kind !== "task";
      if (!(isRecent && isTargetBot && (isShortAction || isNonTaskIntent))) {
        return;
      }
    }

    const simplified = isSimplifiedChinese(cleaned);

    if (intent.kind === "list_memory") {
      await bridge.sendCard(
        msg.chatId,
        buildLarkSchema2Card({
          title: simplified ? "已记住的公司与本群规则" : "已記住的公司與本群規則",
          markdown: this.employeeMemory.formatSummaryForBoss(msg.chatId, simplified),
          color: "blue",
          disableHighlightStrip: true,
        }),
        replyToId,
      );
      return;
    }

    if (intent.kind === "clear_chat_memory") {
      this.employeeMemory.clearChat(msg.chatId);
      await bridge.sendText(
        msg.chatId,
        simplified
          ? "好的老板，已清空本群专属规则（公司通用规则保留）。"
          : "好的老闆，已清空本群專屬規則（公司通用規則保留）。",
        replyToId,
      );
      return;
    }

    if (intent.kind === "forget_memory") {
      const removed = this.employeeMemory.forgetByKeyword(intent.keyword, msg.chatId, {
        includeGlobal: false,
      });
      await bridge.sendText(
        msg.chatId,
        removed > 0
          ? simplified
            ? `好的老板，已忘掉本群 ${removed} 条包含「${intent.keyword}」的规则。`
            : `好的老闆，已忘掉本群 ${removed} 條包含「${intent.keyword}」的規則。`
          : simplified
            ? `本群没找到包含「${intent.keyword}」的规则。`
            : `本群沒找到包含「${intent.keyword}」的規則。`,
        replyToId,
      );
      return;
    }

    if (intent.kind === "view_ledger") {
      const month = currentYearMonth();
      await bridge.sendCard(
        msg.chatId,
        buildLarkSchema2Card({
          title: simplified ? `📊 本群账本（${month}）` : `📊 本群帳本（${month}）`,
          markdown: this.ledger.formatMonthlyReportForBoss(month, simplified, msg.chatId),
          color: "blue",
        }),
        replyToId,
      );
      return;
    }

    if (intent.kind === "undo_ledger") {
      const removed = this.ledger.undoLast(msg.chatId);
      await bridge.sendText(
        msg.chatId,
        removed
          ? simplified
            ? `好的老板，已冲销本群上一笔：${removed.item}（${removed.currency} ${(removed.amountCents / 100).toFixed(2).replace(/\.00$/, "")}）。`
            : `好的老闆，已沖銷本群上一筆：${removed.item}（${removed.currency} ${(removed.amountCents / 100).toFixed(2).replace(/\.00$/, "")}）。`
          : simplified
            ? "本群账本里目前没有可冲销的记录。"
            : "本群帳本裡目前沒有可沖銷的紀錄。",
        replyToId,
      );
      return;
    }

    if (intent.kind === "stop") {
      const jobIds = Array.from(this.activeJobIdsByChat.get(msg.chatId) ?? []);
      if (jobIds.length > 0) {
        for (const id of jobIds) {
          this.abortByJob.get(id)?.abort();
          const info = this.progressMsgByJob.get(id);
          if (info) {
            void info.ownerBridge.patchCard(
              info.messageId,
              buildLarkSchema2Card({
                title: "已停止",
                markdown: "好的老板，已按您要求停下了。",
                color: "grey",
                disableHighlightStrip: true,
              }),
            );
            this.progressMsgByJob.delete(id);
          }
        }
        await bridge.sendText(
          msg.chatId,
          simplified ? "好的老板，已停下。" : "好的老闆，已停下。",
          replyToId,
        );
      } else {
        await bridge.sendText(
          msg.chatId,
          simplified ? "目前没有在跑的任务。" : "目前沒有在跑的任務。",
          replyToId,
        );
      }
      return;
    }

    if (intent.kind === "show_detail") {
      const last = this.lastJobByChat.get(msg.chatId);
      if (!last || !fs.existsSync(last.archivePath)) {
        await bridge.sendText(
          msg.chatId,
          simplified ? "暂无上一笔完整记录。" : "暫無上一筆完整紀錄。",
          replyToId,
        );
        return;
      }
      const full = fs.readFileSync(last.archivePath, "utf8").trim();
      const snippet =
        full.length > 3600
          ? `…（前段已略，以下为最终交付内容）\n\n${full.slice(-3400)}`
          : full;
      await bridge.sendCard(
        msg.chatId,
        buildLarkSchema2Card({
          title: simplified ? "完整工作记录（最终版优先）" : "完整工作紀錄（最終版優先）",
          markdown: snippet,
          color: "grey",
          disableHighlightStrip: true,
        }),
        replyToId,
      );
      return;
    }

    if (intent.kind === "list_schedules") {
      const pending = this.schedules
        .list()
        .filter((i) => i.status === "pending" && i.chatId === msg.chatId);
      if (pending.length === 0) {
        await bridge.sendText(
          msg.chatId,
          simplified
            ? "本群目前没有待发排期。直接说「明早 9 点提醒我发这篇」就能排好。"
            : "本群目前沒有待發排期。直接說「明早 9 點提醒我發這篇」就能排好。",
          replyToId,
        );
        return;
      }
      const lines = pending.map((i) => {
        const dt = new Date(i.publishAtIso).toLocaleString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
        });
        return `- ${dt}｜${i.title}`;
      });
      await bridge.sendText(
        msg.chatId,
        simplified
          ? `本群目前有 ${pending.length} 笔待发提醒：\n${lines.join("\n")}`
          : `本群目前有 ${pending.length} 筆待發提醒：\n${lines.join("\n")}`,
        replyToId,
      );
      return;
    }

    if (intent.kind === "cancel_schedule") {
      const pending = this.schedules
        .list()
        .filter((i) => i.status === "pending" && i.chatId === msg.chatId);
      const last = pending[pending.length - 1];
      if (!last) {
        await bridge.sendText(
          msg.chatId,
          simplified ? "本群目前没有待取消的排期。" : "本群目前沒有待取消的排期。",
          replyToId,
        );
        return;
      }
      this.schedules.markStatus(last.id, "cancelled");
      await bridge.sendText(
        msg.chatId,
        simplified
          ? `好的老板，已取消「${last.title}」的提醒。`
          : `好的老闆，已取消「${last.title}」的提醒。`,
        replyToId,
      );
      return;
    }

    if (intent.kind === "approve_latest") {
      const last = this.lastJobByChat.get(msg.chatId);
      await bridge.sendText(
        msg.chatId,
        last
          ? simplified
            ? "好的老板，这版定稿了！要定闹钟提醒发，直接说「明早 9 点提醒我发」。"
            : "好的老闆，這版定稿了！要定鬧鐘提醒發，直接說「明早 9 點提醒我發」。"
          : simplified
            ? "收到老板，有什么新交办直接说。"
            : "收到老闆，有什麼新交辦直接說。",
        replyToId,
      );
      return;
    }

    const chatName = isGroup ? await bridge.getChatName(msg.chatId) : undefined;
    const cachedCtx = this.chatContextCache.get(msg.chatId);
    const channelContext: ChannelContext =
      cachedCtx ?? (chatName ? detectChannelContext(chatName) : detectChannelContext(undefined, cleaned));
    if (chatName && !cachedCtx) {
      this.saveChatContext(msg.chatId, channelContext);
    }

    if (intent.kind === "schedule_request" && this.options.config.claude.apiKey) {
      const parsed = await parseNaturalScheduleWithAi({
        anthropicApiKey: this.options.config.claude.apiKey,
        baseUrl: this.options.config.claude.baseUrl,
        text: intent.rawText,
      });
      if (!parsed) {
        await bridge.sendText(
          msg.chatId,
          simplified
            ? "老板，这个时间我没完全确认下来（需要是未来时间）。换个说法比如「明早 9 点提醒我发这篇」，我马上给您排好。"
            : "老闆，這個時間我沒完全確認下來（需要是未來時間）。換個說法比如「明早 9 點提醒我發這篇」，我馬上給您排好。",
          replyToId,
        );
        return;
      }
      const referencesPrevious = /这|這|上|刚才|剛才/.test(intent.rawText);
      const last = referencesPrevious ? this.lastJobByChat.get(msg.chatId) : undefined;
      const created = this.schedules.add({
        platform: CHANNEL_TO_PLATFORM[channelContext],
        chatId: msg.chatId,
        title: parsed.title,
        body: last?.lastText ?? parsed.body,
        publishAtIso: parsed.publishAtIso,
        createdBy: msg.senderOpenId,
      });
      const dt = new Date(created.publishAtIso).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
      await bridge.sendText(
        msg.chatId,
        simplified
          ? `好的老板，已排定 ${dt} 提醒您发（「${created.title}」）。想取消直接说「取消排期」。`
          : `好的老闆，已排定 ${dt} 提醒您發（「${created.title}」）。想取消直接說「取消排期」。`,
        replyToId,
      );
      return;
    }

    // Check busy lock BEFORE performing any memory/ledger mutations!
    const pickRoleKey = (): RoleKey => {
      if (/^(拍|开拍|開拍)$/.test(cleaned)) return "youtube-script";
      if (/^(写信|寫信|帮写信|幫寫信|起草修改信)$/.test(cleaned)) return "legal-counsel";
      if (/^(出图|出圖|配图|配圖|画图|畫圖)$/.test(cleaned)) return "visual-designer";
      return role.key;
    };
    const effectiveRoleKey = pickRoleKey();
    if (this.activeJobs.has(`${msg.chatId}:${effectiveRoleKey}`)) {
      await bridge.sendText(
        msg.chatId,
        simplified
          ? "老板稍等，上一件正在收尾（没记账也没改规则），完事了您再发一次我马上接！"
          : "老闆稍等，上一件正在收尾（沒記帳也沒改規則），完事了您再發一次我馬上接！",
        replyToId,
      );
      return;
    }

    let attachmentPaths: string[] = [];
    if (hasAttachments) {
      const downloaded = await bridge.downloadAttachments(
        msg,
        extracted.attachments,
        this.options.config.dataDir,
        this.options.config.maxAttachmentBytes,
      );
      attachmentPaths = downloaded
        .map((d) => d.localPath)
        .filter((p): p is string => Boolean(p));
    }

    if (/^(拍|开拍|開拍)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["youtube-script"],
        chatId: msg.chatId,
        chatName,
        channelContext: "youtube",
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "老板确认要开拍资料包！请根据上一条脚本整理成可直接开拍的执行包：逐镜 Seedance 2.6 英文视频 Prompt、配乐 BPM/情绪规格与 .srt 字幕草稿。",
        autoPipeline: false,
        bridge: this.bridges.get("youtube-script") ?? bridge,
        attachmentPaths,
        simplified,
      });
      return;
    }

    if (/^(写信|寫信|帮写信|幫寫信|起草修改信)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["legal-counsel"],
        chatId: msg.chatId,
        chatName,
        channelContext: "legal",
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "请根据群里上一条合同审查的风险点，直接起草一封简短得体、能直接发给对方的修改沟通函。",
        autoPipeline: false,
        bridge: this.bridges.get("legal-counsel") ?? bridge,
        attachmentPaths,
        simplified,
      });
      return;
    }

    if (/^(出图|出圖|配图|配圖|画图|畫圖)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["visual-designer"],
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "请根据群里刚才最新的文案重点，直接生成一张高质感配图上传。",
        autoPipeline: false,
        bridge: this.bridges.get("visual-designer") ?? bridge,
        attachmentPaths,
        simplified,
      });
      return;
    }

    if (/^(改短|简短点|簡短點|改短一点|改短一點|短一点|短一點)$/.test(cleaned)) {
      await this.runRoleJob({
        role,
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "把上一条回复改短一半，只留最核心的判断和能直接复制用的内容。",
        autoPipeline: false,
        bridge,
        attachmentPaths,
        simplified,
      });
      return;
    }

    if (/^(换简体|換簡體|转简体|轉簡體|改简体|改簡體|简体|簡體)$/.test(cleaned)) {
      await this.runRoleJob({
        role,
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "把上一条内容完整转成自然地道的简体中文商务口吻，直接给成品。",
        autoPipeline: false,
        bridge,
        attachmentPaths,
        simplified: true,
      });
      return;
    }

    const pickMatch = cleaned.match(/^(?:发|發|选|選|要)\s*([ABC])$/i);
    if (pickMatch) {
      const choice = pickMatch[1].toUpperCase();
      await bridge.sendText(
        msg.chatId,
        simplified
          ? `好的老板，先帮您锁定版本 ${choice}！要定闹钟提醒发，直接说「明早 9 点提醒我发」；想改语气随时说。`
          : `好的老闆，先幫您鎖定版本 ${choice}！要定鬧鐘提醒發，直接說「明早 9 點提醒我發」；想改語氣隨時說。`,
        replyToId,
      );
      return;
    }

    if (this.options.config.claude.apiKey && cleaned && isMemoryCue(cleaned)) {
      const distilled = await distillMemoryWithAi({
        anthropicApiKey: this.options.config.claude.apiKey,
        baseUrl: this.options.config.claude.baseUrl,
        text: cleaned,
        chatName,
      });
      if (distilled.status === "ok" && distilled.items.length > 0) {
        const savedTexts: string[] = [];
        for (const item of distilled.items) {
          const res = this.employeeMemory.upsert({
            scope: "chat",
            allowGlobal: false,
            chatId: msg.chatId,
            bucket: item.bucket,
            text: item.text,
            createdBy: msg.senderOpenId,
            source: /别再|別再|不要再|错|錯/.test(cleaned) ? "boss_correction" : "boss_explicit",
          });
          if (res.saved && res.item) savedTexts.push(res.item.text);
        }
        if (savedTexts.length > 0) {
          const isPureRule =
            /^(记住|記住|别忘|別忘|以后|以後|从现在起|從現在起|规定|規定|不要再|别再|別再)/.test(cleaned) &&
            cleaned.length < 120 &&
            !/(帮我|幫我|查一下|写一篇|寫一篇|出一篇|审一下|審一下|看一下|算一下|这篇|這篇|这个合同|這個合同)/.test(cleaned);
          if (isPureRule) {
            await bridge.sendText(
              msg.chatId,
              simplified
                ? `好的老板，已记在本群规矩里（以后长期遵守）：\n${savedTexts.map((t) => `- ${t}`).join("\n")}`
                : `好的老闆，已記在本群規矩裡（以後長期遵守）：\n${savedTexts.map((t) => `- ${t}`).join("\n")}`,
              replyToId,
            );
            return;
          }
        }
      }
    }

    let ledgerSnapshotOverride: string | undefined;
    let hasLedgerDuplicate = false;
    if (
      role.key === "accountant" &&
      this.options.config.claude.apiKey &&
      cleaned &&
      hasAccountingAmountCue(cleaned)
    ) {
      const extractedRes = await extractLedgerEntriesWithAi({
        anthropicApiKey: this.options.config.claude.apiKey,
        baseUrl: this.options.config.claude.baseUrl,
        text: cleaned,
      });
      if (extractedRes.status === "ok" && extractedRes.entries.length > 0) {
        const addedRes = this.ledger.addEntries(
          extractedRes.entries.map((e, idx) => ({
            ...e,
            chatId: msg.chatId,
            createdBy: msg.senderOpenId,
            sourceMessageId: msg.messageId,
            lineIndex: idx,
          })),
        );
        hasLedgerDuplicate = addedRes.duplicates.length > 0;
        const touchedMonths = Array.from(
          new Set([
            ...addedRes.added.map((e) => e.month),
            ...addedRes.duplicates.map((d) => d.incoming.month),
          ]),
        );
        ledgerSnapshotOverride = this.ledger.formatSnapshotForPrompt(
          touchedMonths.length > 0 ? touchedMonths : currentYearMonth(),
          addedRes.duplicates,
          msg.chatId,
        );
      } else if (extractedRes.status === "failed") {
        ledgerSnapshotOverride = "⚠️ 【系统提醒】刚才自动入账抽取接口暂未响应，本条**尚未写入账本**，请提醒老板如确认入账稍后再发一次。";
      }
    }

    const effectivePrompt = cleaned || "请帮我分析并处理附上的文件/图片（注：如为发票仅作识别提示，尚未正式入账）。";

    await this.runRoleJob({
      role,
      chatId: msg.chatId,
      chatName,
      channelContext,
      senderOpenId: msg.senderOpenId,
      replyToId,
      prompt: effectivePrompt,
      autoPipeline: intent.kind === "task" ? intent.autoPipeline : false,
      bridge,
      attachmentPaths,
      ledgerSnapshot: ledgerSnapshotOverride,
      hasLedgerDuplicate,
      simplified,
    });
  }

  private async runRoleJob(params: {
    role: RoleDefinition;
    chatId: string;
    chatName?: string;
    channelContext?: ChannelContext;
    senderOpenId: string;
    replyToId?: string;
    prompt: string;
    autoPipeline: boolean;
    bridge: RegionBridge;
    attachmentPaths?: string[];
    ledgerSnapshot?: string;
    hasLedgerDuplicate?: boolean;
    simplified?: boolean;
  }): Promise<void> {
    const lockKey = `${params.chatId}:${params.role.key}`;
    if (this.activeJobs.has(lockKey)) {
      await params.bridge.sendText(
        params.chatId,
        params.simplified !== false
          ? "老板稍等，马上收完上一件就接这件。"
          : "老闆稍等，馬上收完上一件就接這件。",
        params.replyToId,
      );
      return;
    }

    this.activeJobs.add(lockKey);
    const abortController = new AbortController();
    const jobId = `job-${crypto.randomUUID().slice(0, 12)}`;
    this.abortByJob.set(jobId, abortController);
    const chatJobSet = this.activeJobIdsByChat.get(params.chatId) ?? new Set<string>();
    chatJobSet.add(jobId);
    this.activeJobIdsByChat.set(params.chatId, chatJobSet);

    const simplified = params.simplified ?? isSimplifiedChinese(params.prompt);
    this.simplifiedByJob.set(jobId, simplified);
    if (params.ledgerSnapshot) {
      this.ledgerSnapshotByJob.set(jobId, params.ledgerSnapshot);
    }
    if (params.hasLedgerDuplicate) {
      this.ledgerDuplicateByJob.set(jobId, true);
    }
    if (params.attachmentPaths && params.attachmentPaths.length > 0) {
      this.attachmentsByJob.set(jobId, params.attachmentPaths);
    }

    try {
      const job: HandoffJobContext = {
        jobId,
        region: "lark",
        chatId: params.chatId,
        chatName: params.chatName,
        channelContext: params.channelContext ?? this.chatContextCache.get(params.chatId) ?? "twitter",
        originMessageId: params.replyToId,
        originSenderOpenId: params.senderOpenId,
        bossBrief: params.prompt,
        hopsUsed: 0,
        maxHops: 9,
        qaRetriesUsed: 0,
        maxQaRetries: 2,
        history: [],
        lastArtifactText: "",
      };

      const statusMsg = await params.bridge
        .sendCard(
          params.chatId,
          buildProgressCard({
            title: params.role.displayName,
            subtitle: params.chatName,
            statusText: params.autoPipeline
              ? simplified
                ? "收到老板！整套办妥直接给您拍板…"
                : "收到老闆！整套辦妥直接給您拍板…"
              : simplified
                ? "好的老板，正在办，马上给您结果…"
                : "好的老闆，正在辦，馬上給您結果…",
            color: getRoleCardColor(params.role.key),
          }),
          params.replyToId,
        )
        .catch(() => undefined);
      if (statusMsg) {
        this.progressMsgByJob.set(jobId, {
          messageId: statusMsg,
          ownerBridge: params.bridge,
          chatId: params.chatId,
        });
      }

      if (params.role.key === "group-pm") {
        const pmOrchestrator = new GroupPmOrchestrator();
        const mem = this.employeeMemory.formatForPrompt(params.chatId);
        const chatHistory = await this.buildGroupHistoryContext(params.chatId, params.bridge);
        const mountedKeys = Array.from(this.bridges.keys());
        const allowedMembers = getEffectiveRosterMembers(
          job.channelContext ?? "twitter",
          mountedKeys.length > 0 ? mountedKeys : undefined,
        );
        const pmRes = await pmOrchestrator.run({
          bossBrief: params.prompt,
          channelContext: job.channelContext ?? "twitter",
          chatName: params.chatName,
          chatHistory,
          memoryContext: mem.block,
          ledgerSnapshot: params.ledgerSnapshot,
          attachmentPaths: params.attachmentPaths,
          allowedMembers,
          roles: this.roles,
          signal: abortController.signal,
          onProgress: async (statusText) => {
            const info = this.progressMsgByJob.get(jobId);
            if (!info) return;
            await info.ownerBridge.patchCard(
              info.messageId,
              buildProgressCard({
                title: params.role.displayName,
                subtitle: params.chatName,
                statusText,
                color: getRoleCardColor("group-pm"),
              }),
            );
          },
          executeRole: async (sub) => {
            const subLedger =
              sub.role.key === "accountant"
                ? params.ledgerSnapshot ??
                  this.ledger.formatSnapshotForPrompt(currentYearMonth(), [], params.chatId)
                : undefined;
            return this.runner.execute({
              role: sub.role,
              prompt: sub.prompt,
              bossBrief: sub.bossBrief,
              channelContext: job.channelContext,
              chatName: params.chatName,
              chatHistory,
              memoryContext: mem.block,
              memoryAppliedCount: mem.appliedCount,
              ledgerSnapshot: subLedger,
              transcriptContext: sub.transcriptContext,
              attachmentPaths: params.attachmentPaths,
              generatedImagePaths: sub.generatedImagePaths,
              isFinalQaRound: sub.isFinalQaRound,
              signal: abortController.signal,
            });
          },
        });

        const verdictStatus: CardVerdictStatus =
          pmRes.finalStatus === "blocked"
            ? "blocked"
            : pmRes.finalStatus === "revise"
              ? "revise"
              : params.hasLedgerDuplicate
                ? "duplicate"
                : pmRes.finalStatus === "pass"
                  ? "pass"
                  : "normal";
        const archivePath = this.archiveJobStep(
          job,
          params.role,
          pmRes.stepResults.map((r) => `### ${this.roles[r.roleKey].displayName}\n${r.cleanText}`).join("\n\n") ||
            pmRes.finalText,
          pmRes.plan.steps.map((s) => s.role).join(" → ") || "claude-opus-5-6",
        );
        const jobMeta = {
          jobId,
          chatId: params.chatId,
          archivePath,
          lastText: pmRes.finalText,
          roleKey: params.role.key,
        };
        this.lastJobByChat.set(params.chatId, jobMeta);
        this.jobsById.set(jobId, jobMeta);
        this.lastActiveBotByChat.set(params.chatId, {
          roleKey: params.role.key,
          messageTs: Date.now(),
        });
        this.memory.record(params.chatId, {
          senderType: "bot",
          senderName: params.role.displayName,
          text: redactSensitiveText(pmRes.finalText),
          imagePath: pmRes.generatedImagePaths[0],
        });

        const footerParts: string[] = [];
        if (pmRes.executedRoles.length > 0) {
          footerParts.push(
            `已协同：${pmRes.executedRoles.map((r) => this.roles[r].displayName).join(" → ")}`,
          );
        }
        if (mem.appliedCount > 0) {
          footerParts.push(`已参考公司 ${mem.appliedCount} 条相关规则`);
        }
        const finalCard = buildLarkSchema2Card({
          title:
            verdictStatus === "blocked"
              ? "🔴 群组总理（已拦停待确认）"
              : verdictStatus === "revise"
                ? "⚠️ 群组总理（待修改确认）"
                : verdictStatus === "pass"
                  ? "✅ 群组总理（已把关可直接拍板）"
                  : params.role.displayName,
          subtitle: params.chatName,
          markdown: pmRes.finalText,
          color:
            verdictStatus === "blocked"
              ? "red"
              : verdictStatus === "revise" || verdictStatus === "duplicate"
                ? "orange"
                : getRoleCardColor("group-pm"),
          roleKey: params.role.key,
          jobId,
          footerNote: footerParts.length > 0 ? footerParts.join(" · ") : undefined,
          buttons: getDefaultRoleButtons(
            params.role.key,
            pmRes.stepResults.length > 1,
            simplified,
            verdictStatus,
          ),
          simplified,
          verdictStatus,
        });
        const info = this.progressMsgByJob.get(jobId);
        let delivered = false;
        if (info) {
          delivered = await info.ownerBridge.patchCard(info.messageId, finalCard);
        }
        if (!delivered) {
          await params.bridge.sendCard(params.chatId, finalCard, params.replyToId);
        }
        for (const imgPath of pmRes.generatedImagePaths) {
          await params.bridge.sendImage(params.chatId, imgPath, params.replyToId);
        }
        for (const vidPath of pmRes.generatedVideoPaths) {
          await params.bridge.sendFile(params.chatId, vidPath, params.replyToId);
        }
        return;
      }

      await this.orchestrator.runChain({
        job,
        startRole: params.role.key,
        initialPrompt: params.prompt,
        autoPipeline: params.autoPipeline,
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const safeErr = redactSensitiveText(err instanceof Error ? err.message : String(err)).slice(0, 140);
        const errText = `${simplified ? "老板抱歉，刚才执行卡住了" : "老闆抱歉，剛才執行卡住了"}（${jobId}）：${safeErr}`;
        const progressInfo = this.progressMsgByJob.get(jobId);
        if (progressInfo) {
          const patched = await progressInfo.ownerBridge.patchCard(
            progressInfo.messageId,
            buildLarkSchema2Card({
              title: params.role.displayName,
              markdown: `🔴 ${errText}`,
              color: "red",
            }),
          );
          if (!patched) {
            await params.bridge.sendText(params.chatId, errText, params.replyToId);
          }
        } else {
          await params.bridge.sendText(params.chatId, errText, params.replyToId);
        }
      }
    } finally {
      this.progressMsgByJob.delete(jobId);
      this.ledgerSnapshotByJob.delete(jobId);
      this.ledgerDuplicateByJob.delete(jobId);
      this.attachmentsByJob.delete(jobId);
      this.simplifiedByJob.delete(jobId);
      this.memoryCountByJob.delete(jobId);
      this.abortByJob.delete(jobId);
      const set = this.activeJobIdsByChat.get(params.chatId);
      if (set) {
        set.delete(jobId);
        if (set.size === 0) this.activeJobIdsByChat.delete(params.chatId);
      }
      this.activeJobs.delete(lockKey);
    }
  }
}
