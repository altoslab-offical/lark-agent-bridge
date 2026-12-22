import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import {
  DWClient,
  EventAck,
  TOPIC_CARD,
  TOPIC_ROBOT,
  type DWClientDownStream,
} from "dingtalk-stream";
import type { ApprovalManager } from "../approvals.js";
import type { DingTalkConfig } from "../config.js";
import type { MessageDeduplicator } from "../dedup.js";
import type {
  AgentKind,
  DownloadedAttachment,
  IncomingAttachment,
  IncomingMessage,
  RegionBridgeLike,
  StreamingCardHandle,
} from "../types.js";
import { DingTalkApiClient } from "./api.js";
import { DingTalkStreamingCard } from "./card-streamer.js";

export interface DingTalkBridgeOptions {
  config: DingTalkConfig;
  botProfileId?: string;
  pinnedAgent?: AgentKind;
  dedup: MessageDeduplicator;
  approvals: ApprovalManager;
  streamFlushMs: number;
  onMessage: (msg: IncomingMessage, bridge: RegionBridgeLike) => Promise<void>;
}

export interface ParsedDingTalkEvent {
  messageId: string;
  conversationId: string;
  isGroup: boolean;
  senderOpenId: string;
  senderStaffId?: string;
  msgType: string;
  text: string;
  attachments: IncomingAttachment[];
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
  robotCode?: string;
  createTime?: string;
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const base = path.basename(raw || fallback);
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

export function parseDingTalkRobotEvent(
  rawJson: string,
  fallbackMessageId?: string,
): ParsedDingTalkEvent | null {
  if (!rawJson) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return null;
  }

  const conversationId =
    typeof data.conversationId === "string" ? data.conversationId : "";
  if (!conversationId) return null;

  const messageId =
    typeof data.msgId === "string" && data.msgId
      ? data.msgId
      : (fallbackMessageId ?? "");
  if (!messageId) return null;

  const senderStaffId =
    typeof data.senderStaffId === "string" && data.senderStaffId
      ? data.senderStaffId
      : undefined;
  const senderId =
    typeof data.senderId === "string" && data.senderId
      ? data.senderId
      : undefined;
  const senderOpenId = senderStaffId ?? senderId ?? "";

  const isGroup = String(data.conversationType ?? "1") === "2";
  const msgType = typeof data.msgtype === "string" ? data.msgtype : "text";
  const contentObj =
    data.content && typeof data.content === "object" && !Array.isArray(data.content)
      ? (data.content as Record<string, unknown>)
      : {};

  let text = "";
  const attachments: IncomingAttachment[] = [];

  if (msgType === "text") {
    const textObj =
      data.text && typeof data.text === "object" && !Array.isArray(data.text)
        ? (data.text as Record<string, unknown>)
        : {};
    text = typeof textObj.content === "string" ? textObj.content.trim() : "";
  } else if (msgType === "richText") {
    const parts = Array.isArray(contentObj.richText) ? contentObj.richText : [];
    const textParts: string[] = [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const item = part as Record<string, unknown>;
      if (typeof item.text === "string" && item.text.trim()) {
        textParts.push(item.text);
      } else if (
        item.type === "picture" &&
        typeof item.downloadCode === "string" &&
        item.downloadCode
      ) {
        attachments.push({ type: "image", fileKey: item.downloadCode });
      }
    }
    text = textParts.join(" ").trim();
  } else if (msgType === "picture") {
    const downloadCode =
      typeof contentObj.downloadCode === "string" ? contentObj.downloadCode : "";
    if (downloadCode) {
      attachments.push({ type: "image", fileKey: downloadCode });
    }
  } else if (msgType === "file") {
    const downloadCode =
      typeof contentObj.downloadCode === "string" ? contentObj.downloadCode : "";
    const fileName =
      typeof contentObj.fileName === "string" ? contentObj.fileName : undefined;
    if (downloadCode) {
      attachments.push({ type: "file", fileKey: downloadCode, fileName });
    }
  } else if (msgType === "audio") {
    const recognition =
      typeof contentObj.recognition === "string"
        ? contentObj.recognition.trim()
        : "";
    if (recognition) {
      text = recognition;
    } else if (
      typeof contentObj.downloadCode === "string" &&
      contentObj.downloadCode
    ) {
      attachments.push({
        type: "file",
        fileKey: contentObj.downloadCode,
        fileName: "voice.amr",
      });
    }
  }

  return {
    messageId,
    conversationId,
    isGroup,
    senderOpenId,
    senderStaffId,
    msgType,
    text,
    attachments,
    sessionWebhook:
      typeof data.sessionWebhook === "string" ? data.sessionWebhook : undefined,
    sessionWebhookExpiredTime:
      typeof data.sessionWebhookExpiredTime === "number"
        ? data.sessionWebhookExpiredTime
        : undefined,
    robotCode: typeof data.robotCode === "string" ? data.robotCode : undefined,
    createTime:
      data.createAt !== undefined ? String(data.createAt) : undefined,
  };
}

function cardJsonToMarkdown(cardJson: Record<string, unknown>): {
  title: string;
  markdown: string;
} {
  const header = cardJson.header as
    | { title?: { content?: string } }
    | undefined;
  const title = header?.title?.content ?? "通知";
  const body = cardJson.body as
    | { elements?: Array<{ tag?: string; content?: string }> }
    | undefined;
  const parts: string[] = [];
  for (const el of body?.elements ?? []) {
    if (el.tag === "markdown" && typeof el.content === "string") {
      parts.push(el.content);
    }
  }
  return {
    title,
    markdown: `### ${title}\n\n${parts.join("\n\n") || "(無內容)"}`,
  };
}

interface ChatSessionMeta {
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
  senderStaffId?: string;
  isGroup: boolean;
  robotCode: string;
}

export class DingTalkBridge implements RegionBridgeLike {
  readonly region = "dingtalk" as const;
  readonly botProfileId: string;
  readonly pinnedAgent?: AgentKind;
  readonly botName = "DingTalk Stream Bot";
  readonly supportsInteractiveCards = false;

  private readonly wsClient: DWClient;
  private readonly api: DingTalkApiClient;
  private readonly cfg: DingTalkConfig;
  private readonly dedup: MessageDeduplicator;
  private readonly approvals: ApprovalManager;
  private readonly streamFlushMs: number;
  private readonly onMessage: DingTalkBridgeOptions["onMessage"];
  private readonly chatMeta = new Map<string, ChatSessionMeta>();

  constructor(options: DingTalkBridgeOptions) {
    this.cfg = options.config;
    this.botProfileId = options.botProfileId ?? "dingtalk";
    this.pinnedAgent = options.pinnedAgent;
    this.dedup = options.dedup;
    this.approvals = options.approvals;
    this.streamFlushMs = options.streamFlushMs;
    this.onMessage = options.onMessage;

    this.api = new DingTalkApiClient({
      clientId: this.cfg.clientId,
      clientSecret: this.cfg.clientSecret,
    });

    this.wsClient = new DWClient({
      clientId: this.cfg.clientId,
      clientSecret: this.cfg.clientSecret,
      keepAlive: true,
    });
  }

  async start(): Promise<void> {
    this.wsClient.registerCallbackListener(
      TOPIC_ROBOT,
      (res: DWClientDownStream) => {
        const headerMsgId = res.headers?.messageId;
        // CRITICAL: ACK immediately to prevent DingTalk from retrying delivery.
        if (headerMsgId) {
          this.wsClient.socketCallBackResponse(headerMsgId, {
            status: EventAck.SUCCESS,
            body: "OK",
          });
        }

        const parsed = parseDingTalkRobotEvent(res.data, headerMsgId);
        if (!parsed) return;
        if (this.dedup.isDuplicate(`${this.botProfileId}:msg:${parsed.messageId}`)) return;

        this.chatMeta.set(parsed.conversationId, {
          sessionWebhook: parsed.sessionWebhook,
          sessionWebhookExpiredTime: parsed.sessionWebhookExpiredTime,
          senderStaffId: parsed.senderStaffId,
          isGroup: parsed.isGroup,
          robotCode: parsed.robotCode ?? this.cfg.robotCode,
        });

        const incoming: IncomingMessage = {
          region: "dingtalk",
          botProfileId: this.botProfileId,
          pinnedAgent: this.pinnedAgent,
          eventId: res.headers?.eventId,
          messageId: parsed.messageId,
          chatId: parsed.conversationId,
          chatType: parsed.isGroup ? "group" : "p2p",
          senderOpenId: parsed.senderOpenId,
          senderStaffId: parsed.senderStaffId,
          messageType: parsed.msgType,
          rawContent: res.data,
          normalizedText: parsed.text,
          preExtractedAttachments: parsed.attachments,
          // DingTalk group bots only receive @bot messages by default.
          mentions: parsed.isGroup ? [{ openId: "dingtalk_bot" }] : [],
          createTime: parsed.createTime,
        };

        void this.onMessage(incoming, this).catch((err) => {
          console.error(`[${this.botProfileId}] message handler failed:`, err);
        });
      },
    );

    this.wsClient.registerCallbackListener(
      TOPIC_CARD,
      (res: DWClientDownStream) => {
        const headerMsgId = res.headers?.messageId;
        try {
          const payload = JSON.parse(res.data) as {
            userId?: string;
            content?: string;
          };
          const inner = payload.content
            ? (JSON.parse(payload.content) as {
                cardPrivateData?: { params?: Record<string, unknown> };
              })
            : {};
          const params = inner.cardPrivateData?.params ?? {};
          const requestId =
            typeof params.request_id === "string" ? params.request_id : "";
          const decision = params.decision === "allow";
          if (params.action === "tool_approval" && requestId) {
            const result = this.approvals.resolveAction({
              requestId,
              operatorOpenId: payload.userId ?? "",
              approved: decision,
            });
            if (headerMsgId) {
              this.wsClient.socketCallBackResponse(headerMsgId, {
                status: EventAck.SUCCESS,
                body: JSON.stringify({
                  cardData: {
                    cardParamMap: {
                      status: result.ok
                        ? result.approved
                          ? "✅ 已允許執行"
                          : "⛔ 已拒絕執行"
                        : result.reason,
                    },
                  },
                }),
              });
            }
            return;
          }
        } catch (err) {
          console.warn("[dingtalk] card callback parse error:", err);
        }
        if (headerMsgId) {
          this.wsClient.socketCallBackResponse(headerMsgId, {
            status: EventAck.SUCCESS,
            body: "{}",
          });
        }
      },
    );

    await this.wsClient.connect();
    console.log(`[${this.botProfileId}] Stream long connection started.`);
  }

  stop(): void {
    this.wsClient.disconnect();
  }

  private async deliverMarkdown(
    chatId: string,
    title: string,
    markdown: string,
  ): Promise<void> {
    const meta = this.chatMeta.get(chatId);
    const hasValidWebhook =
      Boolean(meta?.sessionWebhook) &&
      (!meta?.sessionWebhookExpiredTime ||
        Date.now() < meta.sessionWebhookExpiredTime - 30_000);

    if (hasValidWebhook && meta?.sessionWebhook) {
      try {
        await this.api.sendSessionWebhookMarkdown(
          meta.sessionWebhook,
          title,
          markdown,
        );
        return;
      } catch (err) {
        console.warn(
          "[dingtalk] sessionWebhook 失敗，嘗試改用主動訊息 OpenAPI：",
          err instanceof Error ? err.message : err,
        );
      }
    }

    await this.api.sendProactiveMessage({
      isGroup: meta?.isGroup ?? false,
      conversationId: chatId,
      userId: meta?.senderStaffId,
      robotCode: meta?.robotCode ?? this.cfg.robotCode,
      title,
      markdown,
    });
  }

  async sendText(chatId: string, text: string): Promise<void> {
    await this.deliverMarkdown(chatId, "Bot 通知", text);
  }

  async sendCard(
    chatId: string,
    cardJson: Record<string, unknown>,
  ): Promise<string | undefined> {
    const { title, markdown } = cardJsonToMarkdown(cardJson);
    await this.deliverMarkdown(chatId, title, markdown);
    return undefined;
  }

  createStreamingCard(chatId: string, title: string): StreamingCardHandle {
    const meta = this.chatMeta.get(chatId);
    return new DingTalkStreamingCard(
      {
        createAndDeliverCard: (params) => this.api.createAndDeliverCard(params),
        streamCardContent: (params) => this.api.streamCardContent(params),
        sendFallbackMarkdown: (t, md) => this.deliverMarkdown(chatId, t, md),
      },
      {
        conversationId: chatId,
        isGroup: meta?.isGroup ?? false,
        userId: meta?.senderStaffId,
        robotCode: meta?.robotCode ?? this.cfg.robotCode,
        title,
        cardTemplateId: this.cfg.cardTemplateId,
        cardContentKey: this.cfg.cardContentKey,
        flushMs: Math.max(300, this.streamFlushMs),
      },
    );
  }

  async downloadAttachments(
    msg: IncomingMessage,
    attachments: IncomingAttachment[],
    dataDir: string,
    maxBytes: number,
  ): Promise<DownloadedAttachment[]> {
    if (attachments.length === 0) return [];

    const meta = this.chatMeta.get(msg.chatId);
    const robotCode = meta?.robotCode ?? this.cfg.robotCode;
    const chatFolder = sanitizeFileSegment(`dingtalk_${msg.chatId}`, "dingtalk");
    const targetDir = path.join(dataDir, "attachments", chatFolder);
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

    const results: DownloadedAttachment[] = [];

    for (const att of attachments) {
      const fallbackName =
        att.type === "image" ? "image.png" : "attachment.bin";
      const safeName = sanitizeFileSegment(
        att.fileName ?? fallbackName,
        fallbackName,
      );
      const safeMsgId = sanitizeFileSegment(msg.messageId, "msg");
      const destPath = path.join(targetDir, `${safeMsgId}_${safeName}`);

      try {
        const downloadUrl = await this.api.downloadRobotFile(
          att.fileKey,
          robotCode,
        );
        const res = await fetch(downloadUrl);
        if (!res.ok || !res.body) {
          throw new Error(`下載失敗 HTTP ${res.status}`);
        }
        const contentLength = Number.parseInt(
          res.headers.get("content-length") ?? "0",
          10,
        );
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          results.push({
            type: att.type,
            fileKey: att.fileKey,
            originalName: att.fileName ?? safeName,
            error: `檔案過大（${Math.round(contentLength / 1024 / 1024)} MB，上限 ${Math.round(maxBytes / 1024 / 1024)} MB）`,
          });
          continue;
        }

        const outStream = fs.createWriteStream(destPath, { mode: 0o600 });
        await pipeline(Readable.fromWeb(res.body as never), outStream);
        const stat = fs.statSync(destPath);
        if (stat.size > maxBytes) {
          fs.rmSync(destPath, { force: true });
          results.push({
            type: att.type,
            fileKey: att.fileKey,
            originalName: att.fileName ?? safeName,
            error: `檔案下載後超過上限（${Math.round(stat.size / 1024 / 1024)} MB）`,
          });
          continue;
        }

        results.push({
          type: att.type,
          fileKey: att.fileKey,
          originalName: att.fileName ?? safeName,
          localPath: destPath,
        });
      } catch (err) {
        fs.rmSync(destPath, { force: true });
        results.push({
          type: att.type,
          fileKey: att.fileKey,
          originalName: att.fileName ?? safeName,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return results;
  }
}
