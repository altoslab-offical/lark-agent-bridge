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
  getDefaultRoleButtons,
} from "./card-renderer.js";
import { ChatContextMemory } from "./chat-memory.js";
import {
  buildPipelineContextSummary,
  HandoffOrchestrator,
} from "./handoff-bus.js";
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

const ROLE_CARD_COLORS: Record<
  RoleKey,
  "blue" | "wathet" | "turquoise" | "green" | "yellow" | "orange" | "red" | "carmine" | "violet" | "purple" | "indigo" | "grey"
> = {
  "topic-scout": "turquoise",
  copywriter: "indigo",
  "visual-designer": "purple",
  "auto-reply": "wathet",
  "qa-director": "green",
  "patrol-humor": "orange",
  "youtube-script": "carmine",
  accountant: "blue",
  "legal-counsel": "red",
};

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
  /^(拍|開拍|开拍|發|发|發\s*[ABC]|发\s*[ABC]|選\s*[ABC]|选\s*[ABC]|要\s*[ABC]|出圖|出图|配圖|配图|畫圖|画图|改短|簡短點|简短点|改短一點|改短一点|短一點|短一点|換簡體|换简体|轉簡體|转简体|簡體|简体|繁體|繁体|寫信|写信|幫寫信|帮写信|起草修改信|停|算了|取消排程|取消排期|有啥排期|有哪些排程|看完整版|展開明細|ok|OK|行|好|可以|過了|过了|定稿|核准)$/i;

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
  private readonly bridges = new Map<RoleKey, RegionBridge>();
  private readonly orchestrator: HandoffOrchestrator;
  private readonly activeJobs = new Set<string>();
  private readonly lastJobByChat = new Map<
    string,
    { jobId: string; archivePath: string; lastText: string; roleKey: RoleKey }
  >();
  private readonly lastActiveBotByChat = new Map<
    string,
    { roleKey: RoleKey; messageTs: number; botMessageId?: string }
  >();
  private readonly chatContextCache = new Map<string, ChannelContext>();
  private readonly chatContextFile: string;
  private readonly abortByChat = new Map<string, AbortController>();
  private scheduleTimer?: NodeJS.Timeout;

  constructor(private readonly options: SquadCoordinatorOptions) {
    this.roles = getTwitterRoleDefinitions();
    this.runner = new RoleRunner(options.config);
    this.schedules = new ScheduleStore(options.config.dataDir);
    this.memory = new ChatContextMemory(options.config.dataDir, 24);
    this.chatContextFile = path.join(options.config.dataDir, "chat-contexts.json");
    this.loadChatContexts();

    this.orchestrator = new HandoffOrchestrator({
      roles: this.roles,
      getOpenId: (roleKey) => this.bridges.get(roleKey)?.botOpenId,
      executeRole: async (role, prompt, job, isFinalQaRound) => {
        const transcriptContext = buildPipelineContextSummary(job);
        const controller = this.abortByChat.get(job.chatId);
        const bridge = this.bridges.get(role.key) ?? this.getFallbackBridge();
        const chatHistory = await this.buildGroupHistoryContext(job.chatId, bridge);
        return this.runner.execute({
          role,
          prompt,
          bossBrief: job.bossBrief,
          channelContext: job.channelContext,
          chatName: job.chatName,
          chatHistory,
          transcriptContext,
          isFinalQaRound,
          signal: controller?.signal,
        });
      },
      publishRoleMessage: async (role, result, visibleText, job, meta) => {
        const bridge = this.bridges.get(role.key) ?? this.getFallbackBridge();
        if (!bridge) return;

        const archivePath = this.archiveJobStep(job, role, result.cleanText, result.modelUsed);
        this.lastJobByChat.set(job.chatId, {
          jobId: job.jobId,
          archivePath,
          lastText: result.cleanText,
          roleKey: role.key,
        });
        this.lastActiveBotByChat.set(job.chatId, {
          roleKey: role.key,
          messageTs: Date.now(),
        });

        // Save bot output into shared group memory so ALL other bots see it next turn
        this.memory.record(job.chatId, {
          senderType: "bot",
          senderName: role.displayName,
          text: result.cleanText,
          imagePath: result.generatedImagePath,
        });

        // Clean compact plain-text receipt for intermediate multi-bot hops (no raw `**` or walls of text!)
        if (meta?.isCompactReceipt) {
          await bridge.sendText(job.chatId, visibleText, job.originMessageId);
          if (result.generatedImagePath) {
            await bridge.sendImage(
              job.chatId,
              result.generatedImagePath,
              job.originMessageId,
            );
          }
          return;
        }

        const header =
          role.key === "qa-director"
            ? "✅ 總編最終交付（可直接拍板）"
            : role.displayName;
        const cardColor =
          result.directive.kind === "revise" ? "orange" : ROLE_CARD_COLORS[role.key];
        const sourceLine = result.dataSourceLabel
          ? `\n\n*來源：${result.dataSourceLabel}*`
          : "";
        const buttons = getDefaultRoleButtons(role.key, job.history.length > 1);

        const cardJson = buildLarkSchema2Card({
          title: header,
          subtitle: job.chatName,
          markdown: `${visibleText}${sourceLine}`,
          color: cardColor,
          roleKey: role.key,
          jobId: job.jobId,
          buttons,
        });

        try {
          await bridge.sendCard(job.chatId, cardJson, job.originMessageId);
        } catch {
          // Safe fallback if a tenant/client rejects Schema 2.0 buttons
          await bridge.sendCard(
            job.chatId,
            buildLarkSchema2Card({
              title: header,
              markdown: `${visibleText}${sourceLine}`,
              color: cardColor,
            }),
            job.originMessageId,
          );
        }

        if (result.generatedImagePath) {
          await bridge.sendImage(
            job.chatId,
            result.generatedImagePath,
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
      return { toast: "無操作權限", type: "warning" };
    }
    const { chatId, bridge, action } = params;

    if (action === "detail") {
      const last = this.lastJobByChat.get(chatId);
      if (!last || !fs.existsSync(last.archivePath)) {
        return { toast: "暫無完整紀錄", type: "info" };
      }
      const full = fs.readFileSync(last.archivePath, "utf8").trim();
      const snippet = full.length > 3600 ? `${full.slice(0, 3600)}\n\n…（已截斷）` : full;
      await bridge.sendCard(
        chatId,
        buildLarkSchema2Card({
          title: "完整工作紀錄",
          markdown: snippet,
          color: "grey",
        }),
        params.messageId,
      );
      return { toast: "已展開完整紀錄", type: "success" };
    }

    if (action === "approve") {
      const replyText =
        params.roleKey === "accountant"
          ? "收到，這筆帳務已核對確認！補齊憑證或有新進出帳直接傳群裡就行。"
          : params.roleKey === "legal-counsel"
            ? "收到，這版條款已確認！有新合同或對方回覆直接貼來就好。"
            : params.roleKey === "patrol-humor" || params.roleKey === "auto-reply"
              ? "收到，已選定這條回覆！要調整語氣或換個角度直接說。"
              : "收到，這版已定稿！要定時提醒發文，直接跟我說「明早 9 點提醒我發」就行。";
      await bridge.sendText(chatId, replyText, params.messageId);
      return {
        toast: params.roleKey === "accountant" ? "已核對確認" : "已定稿",
        type: "success",
      };
    }

    // Dispatch real follow-up execution asynchronously (keep callback under 3s!)
    const roleMap: Record<string, { role: RoleKey; prompt: string; toast: string }> = {
      shorten: {
        role: (params.roleKey as RoleKey) in this.roles ? (params.roleKey as RoleKey) : "copywriter",
        prompt: "把上一則交付改短一半，保留最關鍵結論與觀點，刪除所有多餘鋪陳。",
        toast: "正在幫您改短…",
      },
      image: {
        role: "visual-designer",
        prompt: "請根據群組剛才產出的定稿文案，直接生成一張高品質配圖上傳。",
        toast: "正在生成配圖…",
      },
      draft_email: {
        role: "legal-counsel",
        prompt: "請根據剛才的合同審查風險點，直接起草一封簡短專業、能直接複製發給對方的修改溝通函。",
        toast: "正在起草修改函…",
      },
      shoot_pack: {
        role: "youtube-script",
        prompt: "老闆確認開拍！請把剛才的腳本整理成可直接開拍的執行包：逐鏡 Seedance 2.6 英文影片 Prompt、配樂 BPM/情緒規格、與 `.srt` 字幕草稿。",
        toast: "正在產出開拍包…",
      },
    };

    const chosen = roleMap[action];
    if (!chosen) return { toast: "操作已收到", type: "info" };

    void this.runRoleJob({
      role: this.roles[chosen.role],
      chatId,
      senderOpenId: params.operatorOpenId,
      replyToId: params.messageId,
      prompt: chosen.prompt,
      autoPipeline: false,
      bridge: this.bridges.get(chosen.role) ?? bridge,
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
            title: `⏰ 該發文了｜${item.title}`,
            markdown: `${item.body}\n\n老闆，內容都備好了，確認沒問題直接複製發出即可。`,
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
    for (const c of this.abortByChat.values()) c.abort();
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

    // Deduplicate non-@ group chatter recording across the multiple role bots in the same chat.
    if (cleaned) {
      const recent = this.memory.getRecent(msg.chatId, 3);
      const alreadyRecorded = recent.some(
        (entry) => entry.senderType === "user" && entry.text === cleaned.slice(0, 1200),
      );
      if (!alreadyRecorded) {
        this.memory.record(msg.chatId, {
          senderType: "user",
          senderName: "老闆/成員",
          text: cleaned,
        });
      }
    }

    const explicitlyMentioned = !isGroup || !this.options.config.groupRequireMention || isBotMentioned(msg, bridge.botOpenId);

    // Smart follow-up gate: allow short direct action replies like "拍", "發 A", "寫信", "出圖"
    // WITHOUT forcing the boss to re-`@` the bot! Only the most recently active bot answers to avoid duplicates.
    if (!explicitlyMentioned) {
      const lastBot = this.lastActiveBotByChat.get(msg.chatId);
      const isRecent = lastBot && Date.now() - lastBot.messageTs < 10 * 60 * 1000;
      const isTargetBot = lastBot && lastBot.roleKey === role.key;
      const isShortAction = SHORT_FOLLOWUP_RE.test(cleaned);
      if (!(isRecent && isTargetBot && isShortAction)) {
        return;
      }
    }

    const replyToId = isGroup ? msg.messageId : undefined;

    if (cleaned === "/whoami") {
      await bridge.sendText(
        msg.chatId,
        `chat_id：${msg.chatId}\nopen_id：${msg.senderOpenId || "(無法取得)"}`,
        replyToId,
      );
      return;
    }

    const access = checkUserAccess(msg.senderOpenId, null, this.options.config);
    if (!access.allowed) {
      await bridge.sendText(msg.chatId, access.reason ?? "您尚未開通此助理權限。", replyToId);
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

    const chatName = isGroup ? await bridge.getChatName(msg.chatId) : undefined;
    const cachedCtx = this.chatContextCache.get(msg.chatId);
    const detected = detectChannelContext(chatName, cleaned);
    // Lock group context when explicitly detected (never overwrite e.g. xhs back to twitter on "出圖")
    const channelContext: ChannelContext =
      chatName || detected !== "twitter" ? detected : cachedCtx ?? "twitter";
    if (chatName || detected !== "twitter") {
      this.saveChatContext(msg.chatId, channelContext);
    }

    // Handle real action follow-ups cleanly!
    if (/^(拍|開拍|开拍)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["youtube-script"],
        chatId: msg.chatId,
        chatName,
        channelContext: "youtube",
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "老闆確認開拍！請根據上一則腳本直接產出開拍執行包：逐鏡 Seedance 2.6 英文影片 Prompt、配樂 BPM/情緒規格與 `.srt` 字幕草稿。",
        autoPipeline: false,
        bridge: this.bridges.get("youtube-script") ?? bridge,
      });
      return;
    }

    if (/^(寫信|写信|幫寫信|帮写信|起草修改信)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["legal-counsel"],
        chatId: msg.chatId,
        chatName,
        channelContext: "legal",
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "請根據群組上一則合同審查風險點，直接起草一封專業簡潔、能直接發給對方的修改溝通函。",
        autoPipeline: false,
        bridge: this.bridges.get("legal-counsel") ?? bridge,
      });
      return;
    }

    if (/^(出圖|出图|配圖|配图|畫圖|画图)$/.test(cleaned)) {
      await this.runRoleJob({
        role: this.roles["visual-designer"],
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "請根據群組剛才產出的最新文案與重點，直接生成一張高質感配圖並上傳。",
        autoPipeline: false,
        bridge: this.bridges.get("visual-designer") ?? bridge,
      });
      return;
    }

    if (/^(改短|簡短點|简短点|改短一點|改短一点|短一點|短一点)$/.test(cleaned)) {
      await this.runRoleJob({
        role,
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "把上一則回覆改短一半，只留最核心的判斷與可直接複製用的內容。",
        autoPipeline: false,
        bridge,
      });
      return;
    }

    if (/^(換簡體|换简体|轉簡體|转简体|簡體|简体)$/.test(cleaned)) {
      await this.runRoleJob({
        role,
        chatId: msg.chatId,
        chatName,
        channelContext,
        senderOpenId: msg.senderOpenId,
        replyToId,
        prompt: "把上一則內容完整轉換成自然道地的中國大陸簡體中文商務口吻，直接交付成品。",
        autoPipeline: false,
        bridge,
      });
      return;
    }

    const pickMatch = cleaned.match(/^(?:發|发|選|选|要)\s*([ABC])$/i);
    if (pickMatch) {
      const choice = pickMatch[1].toUpperCase();
      await bridge.sendText(
        msg.chatId,
        `收到，已幫老闆選定 **版本 ${choice}**！要排定發布時間提醒，直接說「明早 9 點提醒我發」即可；要改語氣直接說。`,
        replyToId,
      );
      return;
    }

    const intent = detectBossIntent(cleaned);

    if (intent.kind === "stop") {
      const controller = this.abortByChat.get(msg.chatId);
      if (controller) {
        controller.abort();
        this.abortByChat.delete(msg.chatId);
        await bridge.sendText(msg.chatId, "好，已停下。", replyToId);
      } else {
        await bridge.sendText(msg.chatId, "目前沒有在跑的任務。", replyToId);
      }
      return;
    }

    if (intent.kind === "show_detail") {
      const last = this.lastJobByChat.get(msg.chatId);
      if (!last || !fs.existsSync(last.archivePath)) {
        await bridge.sendText(msg.chatId, "暫無上一筆完整紀錄。", replyToId);
        return;
      }
      const full = fs.readFileSync(last.archivePath, "utf8").trim();
      const snippet = full.length > 3600 ? `${full.slice(0, 3600)}\n\n…（已截斷）` : full;
      await bridge.sendCard(
        msg.chatId,
        buildLarkSchema2Card({
          title: "完整工作紀錄",
          markdown: snippet,
          color: "grey",
        }),
        replyToId,
      );
      return;
    }

    if (intent.kind === "list_schedules") {
      const pending = this.schedules.list().filter((i) => i.status === "pending");
      if (pending.length === 0) {
        await bridge.sendText(
          msg.chatId,
          "目前沒有待發排期。直接說「明天早上 9 點幫我發這篇」就能排好。",
          replyToId,
        );
        return;
      }
      const lines = pending.map((i) => {
        const dt = new Date(i.publishAtIso).toLocaleString("zh-TW", {
          timeZone: "Asia/Taipei",
          hour12: false,
        });
        return `- ${dt}｜${i.title}`;
      });
      await bridge.sendText(
        msg.chatId,
        `目前有 ${pending.length} 筆待發提醒：\n${lines.join("\n")}`,
        replyToId,
      );
      return;
    }

    if (intent.kind === "cancel_schedule") {
      const pending = this.schedules.list().filter((i) => i.status === "pending");
      const last = pending[pending.length - 1];
      if (!last) {
        await bridge.sendText(msg.chatId, "目前沒有待取消的排期。", replyToId);
        return;
      }
      this.schedules.markStatus(last.id, "cancelled");
      await bridge.sendText(msg.chatId, `好，已取消「${last.title}」的發文提醒。`, replyToId);
      return;
    }

    if (intent.kind === "approve_latest") {
      const last = this.lastJobByChat.get(msg.chatId);
      await bridge.sendText(
        msg.chatId,
        last
          ? "收到，已定稿！要排時間提醒直接說「明早 9 點提醒我發」。"
          : "收到，有什麼新交辦直接說。",
        replyToId,
      );
      return;
    }

    if (intent.kind === "schedule_request" && this.options.config.claude.apiKey) {
      const parsed = await parseNaturalScheduleWithAi({
        anthropicApiKey: this.options.config.claude.apiKey,
        text: intent.rawText,
      });
      if (parsed) {
        const last = this.lastJobByChat.get(msg.chatId);
        const created = this.schedules.add({
          platform: CHANNEL_TO_PLATFORM[channelContext],
          chatId: msg.chatId,
          title: parsed.title,
          body: last?.lastText ?? parsed.body,
          publishAtIso: parsed.publishAtIso,
          createdBy: msg.senderOpenId,
        });
        const dt = new Date(created.publishAtIso).toLocaleString("zh-TW", {
          timeZone: "Asia/Taipei",
          hour12: false,
        });
        await bridge.sendText(
          msg.chatId,
          `好，已排定 ${dt} 提醒老闆發文（「${created.title}」）。想取消說「取消排期」即可。`,
          replyToId,
        );
        return;
      }
    }

    const effectivePrompt = [
      cleaned || "請幫我分析並處理附上的檔案/圖片。",
      attachmentPaths.length > 0
        ? `\n\n[附件檔案路徑：${attachmentPaths.join(", ")}]`
        : "",
    ].join("");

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
  }): Promise<void> {
    const lockKey = `${params.chatId}:${params.role.key}`;
    if (this.activeJobs.has(lockKey)) {
      await params.bridge.sendText(
        params.chatId,
        "稍等老闆，馬上收完上一件就接這件。",
        params.replyToId,
      );
      return;
    }

    this.activeJobs.add(lockKey);
    const abortController = new AbortController();
    this.abortByChat.set(params.chatId, abortController);
    try {
      const job: HandoffJobContext = {
        jobId: `job-${Date.now().toString(36)}`,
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

      if (params.autoPipeline) {
        await params.bridge.sendText(
          params.chatId,
          "收到，整套弄好直接給您拍板版。",
          params.replyToId,
        );
      }

      await this.orchestrator.runChain({
        job,
        startRole: params.role.key,
        initialPrompt: params.prompt,
        autoPipeline: params.autoPipeline,
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        await params.bridge.sendText(
          params.chatId,
          `老闆抱歉，剛才執行卡住了：${err instanceof Error ? err.message : String(err)}`,
          params.replyToId,
        );
      }
    } finally {
      this.activeJobs.delete(lockKey);
      if (this.abortByChat.get(params.chatId) === abortController) {
        this.abortByChat.delete(params.chatId);
      }
    }
  }
}
