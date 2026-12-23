import fs from "node:fs";
import path from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import type { ApprovalManager } from "../approvals.js";
import type { MessageDeduplicator } from "../dedup.js";
import type {
  AgentKind,
  DownloadedAttachment,
  IncomingAttachment,
  IncomingMessage,
  Region,
  RegionBridgeLike,
  StreamingCardHandle,
} from "../types.js";
import { buildApprovalResolvedCardJson } from "./approval-card.js";
import { downloadAttachments as downloadLarkAttachments } from "./attachments.js";
import { StreamingCard, type LarkCardTransport } from "./card-streamer.js";

export interface RegionBridgeOptions {
  region: Region;
  botProfileId?: string;
  pinnedAgent?: AgentKind;
  appId: string;
  appSecret: string;
  dedup: MessageDeduplicator;
  approvals: ApprovalManager;
  streamFlushMs: number;
  onMessage: (msg: IncomingMessage, bridge: RegionBridgeLike) => Promise<void>;
  onQuickAction?: (params: {
    action: string;
    roleKey: string;
    jobId: string;
    operatorOpenId: string;
    chatId: string;
    messageId: string;
    bridge: RegionBridge;
  }) => Promise<{ toast: string; type?: "success" | "info" | "warning" }>;
}

interface RawMessageReceiveEvent {
  event_id?: string;
  sender?: {
    sender_id?: {
      open_id?: string;
      user_id?: string;
      union_id?: string;
    };
    sender_type?: string;
  };
  message?: {
    message_id?: string;
    parent_id?: string;
    root_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    create_time?: string;
    mentions?: Array<{
      key?: string;
      id?: { open_id?: string; user_id?: string; union_id?: string };
      name?: string;
    }>;
  };
}

interface RawCardActionTriggerEvent {
  operator?: {
    open_id?: string;
  };
  context?: {
    open_chat_id?: string;
    open_message_id?: string;
  };
  action?: {
    value?: Record<string, unknown>;
  };
}

function extractNestedCardText(node: unknown, out: string[]): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) extractNestedCardText(item, out);
    return;
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === "string" && obj.text.trim()) {
      out.push(obj.text.trim());
    } else if (typeof obj.content === "string" && obj.content.trim()) {
      out.push(obj.content.trim());
    } else if (obj.title && typeof obj.title === "object") {
      extractNestedCardText(obj.title, out);
    }
    if (obj.elements) extractNestedCardText(obj.elements, out);
    if (obj.body) extractNestedCardText(obj.body, out);
  }
}

export class RegionBridge implements RegionBridgeLike {
  readonly region: Region;
  readonly botProfileId: string;
  readonly pinnedAgent?: AgentKind;
  botOpenId?: string;
  botName?: string;

  private readonly client: lark.Client;
  private readonly wsClient: lark.WSClient;
  private readonly cardTransport: LarkCardTransport;
  private readonly dedup: MessageDeduplicator;
  private readonly approvals: ApprovalManager;
  private readonly streamFlushMs: number;
  private readonly onMessage: RegionBridgeOptions["onMessage"];
  private readonly onQuickAction?: RegionBridgeOptions["onQuickAction"];
  private readonly chatNameCache = new Map<string, string>();

  constructor(options: RegionBridgeOptions) {
    this.region = options.region;
    this.botProfileId = options.botProfileId ?? options.region;
    this.pinnedAgent = options.pinnedAgent;
    this.dedup = options.dedup;
    this.approvals = options.approvals;
    this.streamFlushMs = options.streamFlushMs;
    this.onMessage = options.onMessage;
    this.onQuickAction = options.onQuickAction;

    const domain =
      options.region === "feishu" ? lark.Domain.Feishu : lark.Domain.Lark;

    this.client = new lark.Client({
      appId: options.appId,
      appSecret: options.appSecret,
      domain,
    });

    this.wsClient = new lark.WSClient({
      appId: options.appId,
      appSecret: options.appSecret,
      domain,
      loggerLevel: lark.LoggerLevel.info,
    });

    this.cardTransport = {
      createCardEntity: async (cardJson: string) => {
        const res = await this.client.cardkit.v1.card.create({
          data: {
            type: "card_json",
            data: cardJson,
          },
        });
        if (res.code && res.code !== 0) {
          throw new Error(`cardkit.card.create code=${res.code} msg=${res.msg}`);
        }
        return res.data?.card_id ?? "";
      },
      sendMessage: async (params) => {
        return this.sendInteractiveMessage(
          params.chatId,
          params.content,
          params.replyToMessageId,
        );
      },
      streamCardElementContent: async (params) => {
        const res = await this.client.cardkit.v1.cardElement.content({
          path: {
            card_id: params.cardId,
            element_id: params.elementId,
          },
          data: {
            content: params.content,
            sequence: params.sequence,
          },
        });
        if (res.code && res.code !== 0) {
          throw new Error(
            `cardElement.content code=${res.code} msg=${res.msg}`,
          );
        }
      },
      updateCardSettings: async (params) => {
        const res = await this.client.cardkit.v1.card.settings({
          path: {
            card_id: params.cardId,
          },
          data: {
            settings: params.settings,
            sequence: params.sequence,
          },
        });
        if (res.code && res.code !== 0) {
          throw new Error(`card.settings code=${res.code} msg=${res.msg}`);
        }
      },
      patchMessageCard: async (params) => {
        const res = await this.client.im.v1.message.patch({
          path: { message_id: params.messageId },
          data: { content: params.content },
        });
        if (res.code && res.code !== 0) {
          throw new Error(`message.patch code=${res.code} msg=${res.msg}`);
        }
      },
    };
  }

  private async fetchBotInfo(): Promise<void> {
    try {
      const resp = (await this.client.request({
        method: "GET",
        url: "/open-apis/bot/v3/info",
      })) as {
        code?: number;
        msg?: string;
        bot?: { open_id?: string; app_name?: string };
        data?: { bot?: { open_id?: string; app_name?: string } };
      };
      const bot = resp.bot ?? resp.data?.bot;
      if (bot?.open_id) {
        this.botOpenId = bot.open_id;
      }
      if (bot?.app_name) {
        this.botName = bot.app_name;
      }
      console.log(
        `[${this.botProfileId}] Bot ready: ${this.botName ?? "(unnamed)"} (${this.botOpenId ?? "open_id unknown"})`,
      );
    } catch (err) {
      console.warn(
        `[${this.botProfileId}] 無法取得 bot/v3/info（群組 @Bot 過濾將退回寬鬆判斷）：`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  async start(): Promise<void> {
    await this.fetchBotInfo();

    const eventDispatcher = new lark.EventDispatcher({}).register<{
      "card.action.trigger": (
        data: RawCardActionTriggerEvent,
      ) => Promise<Record<string, unknown>>;
    }>({
      "im.message.receive_v1": async (data: RawMessageReceiveEvent) => {
        // Ignore messages sent by bots to avoid feedback loops.
        if (data.sender?.sender_type === "app") return;

        const message = data.message;
        const messageId = message?.message_id;
        if (!message || !messageId) return;

        // Scope dedup by botProfileId so two bots in the same group both handle the message.
        if (this.dedup.isDuplicate(`${this.botProfileId}:msg:${messageId}`)) return;
        if (
          data.event_id &&
          this.dedup.isDuplicate(`${this.botProfileId}:evt:${data.event_id}`)
        ) {
          return;
        }

        const incoming: IncomingMessage = {
          region: this.region,
          botProfileId: this.botProfileId,
          pinnedAgent: this.pinnedAgent,
          eventId: data.event_id,
          messageId,
          parentId: message.parent_id,
          rootId: message.root_id,
          chatId: message.chat_id ?? "",
          chatType: message.chat_type ?? "p2p",
          senderOpenId: data.sender?.sender_id?.open_id ?? "",
          messageType: message.message_type ?? "",
          rawContent: message.content ?? "",
          createTime: message.create_time,
          mentions: (message.mentions ?? []).map((m) => ({
            key: m.key,
            openId: m.id?.open_id,
            name: m.name,
          })),
        };

        // CRITICAL: Never await long agent work inside WS event handler.
        // Feishu/Lark requires ACK within 3 seconds or it retries 3 times.
        void this.onMessage(incoming, this).catch((err) => {
          console.error(`[${this.botProfileId}] message handler failed:`, err);
        });
      },
      "card.action.trigger": async (data: RawCardActionTriggerEvent) => {
        const value = data.action?.value ?? {};
        if (value.action === "role_quick_action" && this.onQuickAction) {
          const quickAction =
            typeof value.quick_action === "string" ? value.quick_action : "";
          const roleKey =
            typeof value.role_key === "string" ? value.role_key : "";
          const jobId = typeof value.job_id === "string" ? value.job_id : "";
          const operatorOpenId = data.operator?.open_id ?? "";
          const chatId = data.context?.open_chat_id ?? "";
          const messageId = data.context?.open_message_id ?? "";
          const res = await this.onQuickAction({
            action: quickAction,
            roleKey,
            jobId,
            operatorOpenId,
            chatId,
            messageId,
            bridge: this,
          });
          return {
            toast: {
              type: res.type ?? "info",
              content: res.toast,
            },
          };
        }
        if (value.action !== "tool_approval") {
          return {};
        }

        const requestId =
          typeof value.request_id === "string" ? value.request_id : "";
        const decision = value.decision === "allow";
        const operatorOpenId = data.operator?.open_id ?? "";
        const result = this.approvals.resolveAction({
          requestId,
          operatorOpenId,
          approved: decision,
        });

        if (!result.ok) {
          return {
            toast: {
              type: "warning",
              content: result.reason,
            },
          };
        }

        return {
          toast: {
            type: result.approved ? "success" : "info",
            content: result.approved ? "已允許執行" : "已拒絕執行",
          },
          card: {
            type: "raw",
            data: buildApprovalResolvedCardJson({
              approved: result.approved,
              operatorOpenId,
            }),
          },
        };
      },
    });

    await this.wsClient.start({ eventDispatcher });
    console.log(`[${this.botProfileId}] WebSocket long connection started.`);
  }

  private async sendInteractiveMessage(
    chatId: string,
    content: string,
    replyToMessageId?: string,
  ): Promise<string | undefined> {
    if (replyToMessageId) {
      const res = await this.client.im.v1.message.reply({
        path: { message_id: replyToMessageId },
        data: { msg_type: "interactive", content },
      });
      return res.data?.message_id;
    }

    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "interactive",
        content,
      },
    });
    return res.data?.message_id;
  }

  async sendText(
    chatId: string,
    text: string,
    replyToMessageId?: string,
  ): Promise<void> {
    const content = JSON.stringify({ text });
    if (replyToMessageId) {
      await this.client.im.v1.message.reply({
        path: { message_id: replyToMessageId },
        data: { msg_type: "text", content },
      });
      return;
    }
    await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "text",
        content,
      },
    });
  }

  async sendCard(
    chatId: string,
    cardJson: Record<string, unknown>,
    replyToMessageId?: string,
  ): Promise<string | undefined> {
    return this.sendInteractiveMessage(
      chatId,
      JSON.stringify(cardJson),
      replyToMessageId,
    );
  }

  async patchCard(
    messageId: string,
    cardJson: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      const res = await this.client.im.v1.message.patch({
        path: { message_id: messageId },
        data: { content: JSON.stringify(cardJson) },
      });
      return !res.code || res.code === 0;
    } catch {
      return false;
    }
  }

  async sendImage(
    chatId: string,
    filePath: string,
    replyToMessageId?: string,
  ): Promise<string | undefined> {
    const upload = await this.client.im.v1.image.create({
      data: {
        image_type: "message",
        image: fs.createReadStream(filePath),
      },
    });
    const imageKey = upload?.image_key;
    if (!imageKey) {
      throw new Error("Lark im.v1.image.create 未回傳 image_key。");
    }
    const content = JSON.stringify({ image_key: imageKey });
    if (replyToMessageId) {
      const res = await this.client.im.v1.message.reply({
        path: { message_id: replyToMessageId },
        data: { msg_type: "image", content },
      });
      return res.data?.message_id;
    }
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "image",
        content,
      },
    });
    return res.data?.message_id;
  }

  async sendFile(
    chatId: string,
    filePath: string,
    replyToMessageId?: string,
  ): Promise<string | undefined> {
    const ext = path.extname(filePath).toLowerCase();
    const fileType = ext === ".mp4" ? "mp4" : ext === ".pdf" ? "pdf" : "stream";
    const upload = await this.client.im.v1.file.create({
      data: {
        file_type: fileType,
        file_name: path.basename(filePath),
        file: fs.createReadStream(filePath),
      },
    });
    const fileKey = upload?.file_key;
    if (!fileKey) return undefined;
    const content = JSON.stringify({ file_key: fileKey });
    if (replyToMessageId) {
      const res = await this.client.im.v1.message.reply({
        path: { message_id: replyToMessageId },
        data: { msg_type: "file", content },
      });
      return res.data?.message_id;
    }
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "file",
        content,
      },
    });
    return res.data?.message_id;
  }

  createStreamingCard(
    chatId: string,
    title: string,
    replyToMessageId?: string,
  ): StreamingCardHandle {
    return new StreamingCard(this.cardTransport, {
      chatId,
      title,
      replyToMessageId,
      flushMs: this.streamFlushMs,
    });
  }

  async getChatName(chatId: string): Promise<string | undefined> {
    if (!chatId) return undefined;
    const cached = this.chatNameCache.get(chatId);
    if (cached !== undefined) return cached || undefined;
    try {
      const res = await this.client.im.v1.chat.get({
        path: { chat_id: chatId },
      });
      const name = res.data?.name?.trim() ?? "";
      this.chatNameCache.set(chatId, name);
      return name || undefined;
    } catch {
      return undefined;
    }
  }

  async getRecentChatHistory(
    chatId: string,
    limit = 15,
  ): Promise<Array<{ senderType: "user" | "bot"; timeLabel?: string; text: string }>> {
    if (!chatId) return [];
    try {
      const res = await this.client.im.v1.message.list({
        params: {
          container_id_type: "chat",
          container_id: chatId,
          sort_type: "ByCreateTimeDesc",
          page_size: limit,
        },
      });
      const items = res.data?.items ?? [];
      return items
        .slice()
        .reverse()
        .map((m) => {
          const senderType: "user" | "bot" =
            m.sender?.sender_type === "app" ? "bot" : "user";
          const createMs = Number(m.create_time);
          const timeLabel =
            Number.isFinite(createMs) && createMs > 0
              ? new Date(createMs).toLocaleTimeString("zh-TW", {
                  timeZone: "Asia/Taipei",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })
              : undefined;
          let text = "";
          try {
            const parsed = JSON.parse(m.body?.content ?? "{}") as {
              text?: string;
              title?: string;
              header?: { title?: { content?: string } };
              elements?: unknown;
              body?: unknown;
            };
            if (typeof parsed.text === "string" && parsed.text.trim()) {
              text = parsed.text;
            } else {
              const parts: string[] = [];
              if (typeof parsed.title === "string" && parsed.title.trim()) {
                parts.push(parsed.title.trim());
              }
              if (typeof parsed.header?.title?.content === "string" && parsed.header.title.content.trim()) {
                parts.push(parsed.header.title.content.trim());
              }
              extractNestedCardText(parsed.body ?? parsed.elements, parts);
              text = parts.join(" ");
            }
          } catch {
            text = "";
          }
          return { senderType, timeLabel, text: text.trim().slice(0, 600) };
        })
        .filter((x) => Boolean(x.text));
    } catch {
      return [];
    }
  }

  async downloadAttachments(
    msg: IncomingMessage,
    attachments: IncomingAttachment[],
    dataDir: string,
    maxBytes: number,
  ): Promise<DownloadedAttachment[]> {
    return downloadLarkAttachments(
      this.client,
      msg,
      attachments,
      dataDir,
      maxBytes,
    );
  }
}
