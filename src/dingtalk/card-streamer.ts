import crypto from "node:crypto";
import { truncateCardMarkdown } from "../lark/card-streamer.js";
import type { StreamingCardHandle } from "../types.js";

export const DINGTALK_STREAM_MAX_CHARS = 2_400;
export const DINGTALK_MD_CHUNK_CHARS = 16_000;

export interface DingTalkCardTransport {
  createAndDeliverCard(params: {
    cardTemplateId: string;
    outTrackId: string;
    contentKey: string;
    initialContent: string;
    isGroup: boolean;
    conversationId: string;
    userId?: string;
    robotCode: string;
  }): Promise<void>;
  streamCardContent(params: {
    outTrackId: string;
    key: string;
    content: string;
    isFinalize: boolean;
    isError?: boolean;
  }): Promise<void>;
  sendFallbackMarkdown(title: string, markdown: string): Promise<void>;
}

export interface DingTalkStreamingCardOptions {
  conversationId: string;
  isGroup: boolean;
  userId?: string;
  robotCode: string;
  title: string;
  cardTemplateId?: string;
  cardContentKey?: string;
  flushMs?: number;
  streamMaxChars?: number;
  chunkMaxChars?: number;
  onWarn?: (message: string, err?: unknown) => void;
}

export function splitMarkdownChunks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + maxChars);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end - 1);
      if (nl > cursor + Math.floor(maxChars * 0.5)) {
        end = nl + 1;
      }
    }
    chunks.push(text.slice(cursor, end));
    cursor = end;
  }
  return chunks;
}

export class DingTalkStreamingCard implements StreamingCardHandle {
  private readonly contentKey: string;
  private readonly flushMs: number;
  private readonly streamMaxChars: number;
  private readonly chunkMaxChars: number;
  private readonly onWarn: (message: string, err?: unknown) => void;

  private mode: "ai_card" | "webhook" = "webhook";
  private outTrackId = "";
  private latestText = "⏳ 思考與執行中...";
  private lastFlushedText = "";
  private lastFlushAt = 0;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly transport: DingTalkCardTransport,
    private readonly options: DingTalkStreamingCardOptions,
  ) {
    this.contentKey = options.cardContentKey ?? "markdown";
    this.flushMs = Math.max(150, options.flushMs ?? 300);
    this.streamMaxChars = options.streamMaxChars ?? DINGTALK_STREAM_MAX_CHARS;
    this.chunkMaxChars = options.chunkMaxChars ?? DINGTALK_MD_CHUNK_CHARS;
    this.onWarn =
      options.onWarn ??
      ((msg, err) => {
        console.warn(`[DingTalkCard] ${msg}`, err ?? "");
      });
  }

  async start(): Promise<void> {
    if (!this.options.cardTemplateId) {
      this.mode = "webhook";
      return;
    }

    if (!this.options.isGroup && !this.options.userId) {
      this.onWarn("缺少私聊 userId (senderStaffId)，降級為 sessionWebhook Markdown 模式。");
      this.mode = "webhook";
      return;
    }

    this.outTrackId = `dt_${crypto.randomUUID()}`;
    try {
      await this.transport.createAndDeliverCard({
        cardTemplateId: this.options.cardTemplateId,
        outTrackId: this.outTrackId,
        contentKey: this.contentKey,
        initialContent: this.latestText,
        isGroup: this.options.isGroup,
        conversationId: this.options.conversationId,
        userId: this.options.userId,
        robotCode: this.options.robotCode,
      });
      this.mode = "ai_card";
      this.lastFlushedText = this.latestText;
    } catch (err) {
      this.mode = "webhook";
      this.onWarn(
        "釘釘 AI 卡片建立失敗，自動降級為 sessionWebhook Markdown 模式。",
        err instanceof Error ? err.message : err,
      );
    }
  }

  push(fullText: string): void {
    if (this.closed) return;
    this.latestText = fullText || "...";

    if (this.mode !== "ai_card") {
      // Avoid spamming chat with dozens of separate webhook messages during streaming.
      return;
    }

    const elapsed = Date.now() - this.lastFlushAt;
    if (elapsed >= this.flushMs) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      this.enqueueStream(false);
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.enqueueStream(false);
      }, this.flushMs - elapsed);
      this.flushTimer.unref?.();
    }
  }

  private enqueueStream(isFinalize: boolean, isError = false): void {
    if (!this.outTrackId) return;
    const content = truncateCardMarkdown(this.latestText, this.streamMaxChars);
    if (!isFinalize && content === this.lastFlushedText) return;

    this.lastFlushAt = Date.now();
    this.lastFlushedText = content;

    this.flushChain = this.flushChain.then(async () => {
      try {
        await this.transport.streamCardContent({
          outTrackId: this.outTrackId,
          key: this.contentKey,
          content,
          isFinalize,
          isError,
        });
      } catch (err) {
        this.onWarn(
          `釘釘 AI 卡片串流更新失敗 (finalize=${isFinalize})`,
          err instanceof Error ? err.message : err,
        );
      }
    });
  }

  private async sendChunkedMarkdown(title: string, text: string): Promise<void> {
    const chunks = splitMarkdownChunks(text, this.chunkMaxChars);
    for (let i = 0; i < chunks.length; i++) {
      const partTitle =
        chunks.length > 1 ? `${title} (${i + 1}/${chunks.length})` : title;
      try {
        await this.transport.sendFallbackMarkdown(partTitle, chunks[i]!);
      } catch (err) {
        this.onWarn(
          `釘釘 Markdown 回覆失敗 (${i + 1}/${chunks.length})`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  async finish(
    finalText: string,
    status: "done" | "error" | "aborted" = "done",
  ): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const body = finalText.trim() || "(無輸出)";
    const statusLabel =
      status === "done"
        ? "已完成"
        : status === "aborted"
          ? "已中止"
          : "執行失敗";
    const title = `${this.options.title} ${statusLabel}`;

    if (this.mode === "ai_card" && this.outTrackId) {
      this.latestText = body;
      this.enqueueStream(true, status === "error");
      await this.flushChain;

      // Overflow protection: AI Card streaming caps length around a few KB,
      // so send the complete un-truncated markdown as follow-up if needed.
      if (body.length > this.streamMaxChars) {
        await this.sendChunkedMarkdown(
          `${title}（完整內容）`,
          body,
        );
      }
      return;
    }

    await this.sendChunkedMarkdown(title, `### ${title}\n\n${body}`);
  }
}
