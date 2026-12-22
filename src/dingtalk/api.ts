import crypto from "node:crypto";

const DINGTALK_API_BASE = "https://api.dingtalk.com";
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

export interface DingTalkCreateAndDeliverCardParams {
  cardTemplateId: string;
  outTrackId: string;
  contentKey: string;
  initialContent: string;
  isGroup: boolean;
  conversationId: string;
  userId?: string;
  robotCode: string;
}

export interface DingTalkStreamCardParams {
  outTrackId: string;
  key: string;
  content: string;
  isFinalize: boolean;
  isError?: boolean;
}

export interface DingTalkProactiveMessageParams {
  isGroup: boolean;
  conversationId: string;
  userId?: string;
  robotCode: string;
  title: string;
  markdown: string;
}

export interface DingTalkApiClientOptions {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

export class DingTalkApiClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;

  private cachedToken: CachedToken | null = null;
  private tokenPromise: Promise<string> | null = null;

  constructor(options: DingTalkApiClientOptions) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  async getAccessToken(): Promise<string> {
    const now = this.nowFn();
    if (this.cachedToken && now < this.cachedToken.expiresAt) {
      return this.cachedToken.token;
    }
    if (this.tokenPromise) {
      return this.tokenPromise;
    }

    this.tokenPromise = (async () => {
      try {
        const res = await this.fetchImpl(
          `${DINGTALK_API_BASE}/v1.0/oauth2/accessToken`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              appKey: this.clientId,
              appSecret: this.clientSecret,
            }),
          },
        );
        const body = (await res.json().catch(() => ({}))) as {
          accessToken?: string;
          expireIn?: number;
          code?: string;
          message?: string;
        };
        if (!res.ok || !body.accessToken) {
          throw new Error(
            `DingTalk OAuth 失敗 (HTTP ${res.status}): ${body.code ?? ""} ${body.message ?? ""}`.trim(),
          );
        }
        const ttlMs = Math.max(
          60_000,
          ((body.expireIn ?? 7200) * 1000) - TOKEN_REFRESH_BUFFER_MS,
        );
        this.cachedToken = {
          token: body.accessToken,
          expiresAt: this.nowFn() + ttlMs,
        };
        return body.accessToken;
      } finally {
        this.tokenPromise = null;
      }
    })();

    return this.tokenPromise;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(`${DINGTALK_API_BASE}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { raw: text.slice(0, 200) };
      }
    }
    if (!res.ok) {
      throw new Error(
        `DingTalk API ${method} ${path} 失敗 (HTTP ${res.status}): ${String(parsed.code ?? "")} ${String(parsed.message ?? parsed.raw ?? "")}`.trim(),
      );
    }
    return parsed as T;
  }

  async createAndDeliverCard(
    params: DingTalkCreateAndDeliverCardParams,
  ): Promise<void> {
    const openSpaceId = params.isGroup
      ? `dtv1.card//IM_GROUP.${params.conversationId}`
      : `dtv1.card//IM_ROBOT.${params.userId ?? ""}`;

    const body: Record<string, unknown> = {
      cardTemplateId: params.cardTemplateId,
      outTrackId: params.outTrackId,
      callbackType: "STREAM",
      openSpaceId,
      cardData: {
        cardParamMap: {
          [params.contentKey]: params.initialContent,
          flowStatus: "1",
        },
      },
    };

    if (params.isGroup) {
      body.imGroupOpenSpaceModel = { supportForward: true };
      body.imGroupOpenDeliverModel = { robotCode: params.robotCode };
    } else {
      body.imRobotOpenSpaceModel = { supportForward: true };
      body.imRobotOpenDeliverModel = { spaceType: "IM_ROBOT" };
    }

    await this.requestJson("POST", "/v1.0/card/instances/createAndDeliver", body);
  }

  async streamCardContent(params: DingTalkStreamCardParams): Promise<void> {
    await this.requestJson("PUT", "/v1.0/card/streaming", {
      outTrackId: params.outTrackId,
      guid: crypto.randomUUID(),
      key: params.key,
      content: params.content,
      // DingTalk requires isFull=true for markdown components to avoid syntax corruption.
      isFull: true,
      isFinalize: params.isFinalize,
      isError: Boolean(params.isError),
    });
  }

  async downloadRobotFile(
    downloadCode: string,
    robotCode: string,
  ): Promise<string> {
    const res = await this.requestJson<{ downloadUrl?: string }>(
      "POST",
      "/v1.0/robot/messageFiles/download",
      {
        downloadCode,
        robotCode,
      },
    );
    if (!res.downloadUrl) {
      throw new Error("DingTalk messageFiles/download 未回傳 downloadUrl");
    }
    return res.downloadUrl;
  }

  async sendSessionWebhookMarkdown(
    webhookUrl: string,
    title: string,
    markdown: string,
  ): Promise<void> {
    const res = await this.fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: { title, text: markdown },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      errcode?: number;
      errmsg?: string;
    };
    if (!res.ok || (body.errcode !== undefined && body.errcode !== 0)) {
      throw new Error(
        `DingTalk sessionWebhook markdown 失敗 (HTTP ${res.status}): errcode=${body.errcode ?? "?"} ${body.errmsg ?? ""}`.trim(),
      );
    }
  }

  async sendSessionWebhookText(webhookUrl: string, text: string): Promise<void> {
    const res = await this.fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        msgtype: "text",
        text: { content: text },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      errcode?: number;
      errmsg?: string;
    };
    if (!res.ok || (body.errcode !== undefined && body.errcode !== 0)) {
      throw new Error(
        `DingTalk sessionWebhook text 失敗 (HTTP ${res.status}): errcode=${body.errcode ?? "?"} ${body.errmsg ?? ""}`.trim(),
      );
    }
  }

  async sendProactiveMessage(
    params: DingTalkProactiveMessageParams,
  ): Promise<void> {
    const msgParam = JSON.stringify({
      title: params.title,
      text: params.markdown,
    });
    if (params.isGroup) {
      await this.requestJson("POST", "/v1.0/robot/groupMessages/send", {
        robotCode: params.robotCode,
        openConversationId: params.conversationId,
        msgKey: "sampleMarkdown",
        msgParam,
      });
      return;
    }

    if (!params.userId) {
      throw new Error("DingTalk 私聊主動訊息缺少 userId (senderStaffId)");
    }

    await this.requestJson("POST", "/v1.0/robot/oToMessages/batchSend", {
      robotCode: params.robotCode,
      userIds: [params.userId],
      msgKey: "sampleMarkdown",
      msgParam,
    });
  }
}
