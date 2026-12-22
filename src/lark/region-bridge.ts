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
  action?: {
    value?: Record<string, unknown>;
  };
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

  constructor(options: RegionBridgeOptions) {
    this.region = options.region;
    this.botProfileId = options.botProfileId ?? options.region;
    this.pinnedAgent = options.pinnedAgent;
    this.dedup = options.dedup;
    this.approvals = options.approvals;
    this.streamFlushMs = options.streamFlushMs;
    this.onMessage = options.onMessage;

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
