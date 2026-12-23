export type Region = "feishu" | "lark" | "dingtalk";

export type AgentKind = "claude" | "codex";

export type ApprovalMode = "card" | "auto" | "readonly";

export interface ChatSession {
  key: string;
  region: Region;
  chatId: string;
  agent: AgentKind;
  cwd: string;
  claudeSessionId?: string;
  codexThreadId?: string;
  claudeModel?: string;
  codexModel?: string;
  approvalMode?: ApprovalMode;
  updatedAt: string;
}

export interface IncomingAttachment {
  type: "image" | "file";
  fileKey: string;
  fileName?: string;
  localPath?: string;
}

export interface MessageMention {
  key?: string;
  openId?: string;
  name?: string;
}

export interface IncomingMessage {
  region: Region;
  botProfileId?: string;
  pinnedAgent?: AgentKind;
  eventId?: string;
  messageId: string;
  parentId?: string;
  rootId?: string;
  chatId: string;
  chatType: "p2p" | "group" | string;
  senderOpenId: string;
  senderStaffId?: string;
  messageType: string;
  rawContent: string;
  normalizedText?: string;
  preExtractedAttachments?: IncomingAttachment[];
  mentions: MessageMention[];
  createTime?: string;
}

export interface AgentRunResult {
  text: string;
  sessionId?: string;
  costUsd?: number;
  durationMs?: number;
  aborted?: boolean;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
  decidedBy?: string;
}

export interface ToolApprovalRequest {
  toolName: string;
  input: Record<string, unknown>;
  summary: string;
  signal?: AbortSignal;
}

export type ToolApprovalRequester = (
  req: ToolApprovalRequest,
) => Promise<ApprovalDecision>;

export interface AgentRunnerContext {
  session: ChatSession;
  prompt: string;
  approvalMode: ApprovalMode;
  signal: AbortSignal;
  onUpdate: (fullText: string) => void;
  requestApproval?: ToolApprovalRequester;
}

export interface AgentRunner {
  run(ctx: AgentRunnerContext): Promise<AgentRunResult>;
}

export interface StreamingCardHandle {
  start(): Promise<void>;
  push(fullText: string): void;
  finish(finalText: string, status?: "done" | "error" | "aborted"): Promise<void>;
}

export interface DownloadedAttachment {
  type: "image" | "file";
  fileKey: string;
  originalName: string;
  localPath?: string;
  error?: string;
}

export interface RegionBridgeLike {
  readonly region: Region;
  readonly botProfileId?: string;
  readonly pinnedAgent?: AgentKind;
  readonly botOpenId?: string;
  readonly botName?: string;
  readonly supportsInteractiveCards?: boolean;
  start?(): Promise<void>;
  stop?(): Promise<void> | void;
  sendText(
    chatId: string,
    text: string,
    replyToMessageId?: string,
  ): Promise<void>;
  sendCard(
    chatId: string,
    cardJson: Record<string, unknown>,
    replyToMessageId?: string,
  ): Promise<string | undefined>;
  createStreamingCard(
    chatId: string,
    title: string,
    replyToMessageId?: string,
  ): StreamingCardHandle;
  downloadAttachments(
    msg: IncomingMessage,
    attachments: IncomingAttachment[],
    dataDir: string,
    maxBytes: number,
  ): Promise<DownloadedAttachment[]>;
}
