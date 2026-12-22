import type { StreamingCardHandle } from "../types.js";

const CARDKIT_MAX_CONTENT_CHARS = 24_000;
const FALLBACK_PATCH_FLUSH_MS = 1_200;

export interface LarkCardTransport {
  createCardEntity(cardJson: string): Promise<string>;
  sendMessage(params: {
    chatId: string;
    msgType: "interactive";
    content: string;
    replyToMessageId?: string;
  }): Promise<string | undefined>;
  streamCardElementContent(params: {
    cardId: string;
    elementId: string;
    content: string;
    sequence: number;
  }): Promise<void>;
  updateCardSettings(params: {
    cardId: string;
    settings: string;
    sequence: number;
  }): Promise<void>;
  patchMessageCard(params: {
    messageId: string;
    content: string;
  }): Promise<void>;
}

export interface StreamingCardOptions {
  chatId: string;
  title: string;
  replyToMessageId?: string;
  flushMs?: number;
  maxChars?: number;
  onWarn?: (message: string, err?: unknown) => void;
}

type CardHeaderTemplate = "blue" | "green" | "red" | "orange" | "grey";

export function truncateCardMarkdown(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const notice = "\n\n...(內容過長，僅保留前段與最新輸出)...\n\n";
  if (maxChars <= notice.length + 16) {
    return text.slice(0, Math.max(0, maxChars));
  }
  const budget = maxChars - notice.length;
  const headLen = Math.floor(budget * 0.25);
  const tailLen = budget - headLen;
  return `${text.slice(0, headLen)}${notice}${text.slice(text.length - tailLen)}`;
}

function buildInteractiveCardJson(params: {
  title: string;
  content: string;
  template: CardHeaderTemplate;
  streamingMode: boolean;
  summary: string;
  elementId?: string;
}): Record<string, unknown> {
  const mdElement: Record<string, unknown> = {
    tag: "markdown",
    content: params.content,
  };
  if (params.elementId) {
    mdElement.element_id = params.elementId;
  }

  return {
    schema: "2.0",
    config: {
      streaming_mode: params.streamingMode,
      summary: { content: params.summary },
    },
    header: {
      template: params.template,
      title: {
        tag: "plain_text",
        content: params.title,
      },
    },
    body: {
      elements: [mdElement],
    },
  };
}

export class StreamingCard implements StreamingCardHandle {
  private readonly elementId = "md_out";
  private readonly maxChars: number;
  private readonly cardKitFlushMs: number;
  private readonly onWarn: (message: string, err?: unknown) => void;

  private mode: "cardkit" | "patch" | "none" = "none";
  private cardId = "";
  private messageId = "";
  private seq = 1;
  private latestText = "⏳ 思考與執行中...";
  private lastFlushedText = "";
  private lastFlushAt = 0;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly transport: LarkCardTransport,
    private readonly options: StreamingCardOptions,
  ) {
    this.maxChars = options.maxChars ?? CARDKIT_MAX_CONTENT_CHARS;
    this.cardKitFlushMs = Math.max(100, options.flushMs ?? 250);
    this.onWarn =
      options.onWarn ??
      ((msg, err) => {
        console.warn(`[StreamingCard] ${msg}`, err ?? "");
      });
  }

  async start(): Promise<void> {
    const initialJson = buildInteractiveCardJson({
      title: this.options.title,
      content: this.latestText,
      template: "blue",
      streamingMode: true,
      summary: `${this.options.title} 執行中...`,
      elementId: this.elementId,
    });

    try {
      const cardId = await this.transport.createCardEntity(
        JSON.stringify(initialJson),
      );
      if (!cardId) {
        throw new Error("CardKit create returned empty card_id");
      }
      this.cardId = cardId;
      this.mode = "cardkit";
      const sentMsgId = await this.transport.sendMessage({
        chatId: this.options.chatId,
        msgType: "interactive",
        content: JSON.stringify({
          type: "card",
          data: { card_id: this.cardId },
        }),
        replyToMessageId: this.options.replyToMessageId,
      });
      this.messageId = sentMsgId ?? "";
      this.lastFlushedText = this.latestText;
      return;
    } catch (err) {
      this.onWarn(
        "CardKit 2.0 無法建立（可能尚未開通 cardkit:card:write 權限），改用普通卡片 patch 降級模式。",
        err instanceof Error ? err.message : err,
      );
    }

    // Fallback: standard interactive card updated via im.v1.message.patch
    try {
      const fallbackJson = buildInteractiveCardJson({
        title: this.options.title,
        content: this.latestText,
        template: "blue",
        streamingMode: false,
        summary: `${this.options.title} 執行中...`,
      });
      const sentMsgId = await this.transport.sendMessage({
        chatId: this.options.chatId,
        msgType: "interactive",
        content: JSON.stringify(fallbackJson),
        replyToMessageId: this.options.replyToMessageId,
      });
      this.messageId = sentMsgId ?? "";
      this.mode = this.messageId ? "patch" : "none";
      this.lastFlushedText = this.latestText;
    } catch (err) {
      this.mode = "none";
      this.onWarn(
        "無法發送初始進度卡片。",
        err instanceof Error ? err.message : err,
      );
    }
  }

  push(fullText: string): void {
    if (this.closed || this.mode === "none") return;
    this.latestText = truncateCardMarkdown(fullText || "...", this.maxChars);

    const interval =
      this.mode === "cardkit" ? this.cardKitFlushMs : FALLBACK_PATCH_FLUSH_MS;
    const elapsed = Date.now() - this.lastFlushAt;

    if (elapsed >= interval) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      this.enqueueFlush(false);
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.enqueueFlush(false);
      }, interval - elapsed);
      this.flushTimer.unref?.();
    }
  }

  private enqueueFlush(force: boolean, template?: CardHeaderTemplate, summary?: string): void {
    const content = this.latestText;
    if (!force && content === this.lastFlushedText) return;

    this.lastFlushAt = Date.now();
    this.lastFlushedText = content;

    if (this.mode === "cardkit" && this.cardId) {
      const sequence = this.seq++;
      this.flushChain = this.flushChain.then(async () => {
        try {
          await this.transport.streamCardElementContent({
            cardId: this.cardId,
            elementId: this.elementId,
            content,
            sequence,
          });
        } catch (err) {
          this.onWarn(
            `CardKit 串流更新失敗 (seq=${sequence})`,
            err instanceof Error ? err.message : err,
          );
        }
      });
      return;
    }

    if (this.mode === "patch" && this.messageId) {
      const patchJson = buildInteractiveCardJson({
        title: this.options.title,
        content,
        template: template ?? "blue",
        streamingMode: false,
        summary: summary ?? `${this.options.title} 執行中...`,
      });
      this.flushChain = this.flushChain.then(async () => {
        try {
          await this.transport.patchMessageCard({
            messageId: this.messageId,
            content: JSON.stringify(patchJson),
          });
        } catch (err) {
          this.onWarn(
            "卡片 patch 更新失敗",
            err instanceof Error ? err.message : err,
          );
        }
      });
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

    const template: CardHeaderTemplate =
      status === "done" ? "green" : status === "aborted" ? "orange" : "red";
    const statusLabel =
      status === "done"
        ? "已完成"
        : status === "aborted"
          ? "已中止"
          : "執行失敗";
    const summary = `${this.options.title} ${statusLabel}`;

    this.latestText = truncateCardMarkdown(
      finalText.trim() || "(無輸出)",
      this.maxChars,
    );

    if (this.mode === "cardkit" && this.cardId) {
      this.enqueueFlush(true, template, summary);
      await this.flushChain;

      const sequence = this.seq++;
      try {
        await this.transport.updateCardSettings({
          cardId: this.cardId,
          settings: JSON.stringify({
            config: {
              streaming_mode: false,
              summary: { content: summary },
            },
          }),
          sequence,
        });
      } catch (err) {
        this.onWarn(
          `關閉 CardKit streaming_mode 失敗 (seq=${sequence})`,
          err instanceof Error ? err.message : err,
        );
      }
      return;
    }

    if (this.mode === "patch" && this.messageId) {
      this.enqueueFlush(true, template, summary);
      await this.flushChain;
    }
  }
}
