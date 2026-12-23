import type { Region } from "../types.js";

export type RoleKey =
  | "group-pm"
  | "topic-scout"
  | "copywriter"
  | "visual-designer"
  | "auto-reply"
  | "qa-director"
  | "patrol-humor"
  | "youtube-script"
  | "accountant"
  | "legal-counsel";

export type RoleProvider = "openai" | "anthropic";

export type ChannelContext =
  | "twitter"
  | "overseas"
  | "threads"
  | "xhs"
  | "youtube"
  | "douyin"
  | "accounting"
  | "legal";

export interface RoleDefinition {
  key: RoleKey;
  displayName: string;
  title: string;
  provider: RoleProvider;
  model: string;
  fallbackModel?: string;
  imageModel?: string;
  imageDraftModel?: string;
  playbookPath: string;
  supportsWebSearch?: boolean;
  supportsImageGen?: boolean;
  description: string;
}

export interface RoleBotCredentials {
  roleKey: RoleKey;
  region: Region;
  appId: string;
  appSecret: string;
}

export interface HandoffDirective {
  kind: "handoff" | "pass" | "revise" | "blocked";
  targetRole?: RoleKey;
  instruction?: string;
}

export interface RoleExecutionInput {
  role: RoleDefinition;
  prompt: string;
  bossBrief: string;
  channelContext?: ChannelContext;
  chatName?: string;
  chatHistory?: string;
  memoryContext?: string;
  memoryAppliedCount?: number;
  ledgerSnapshot?: string;
  transcriptContext?: string;
  attachmentPaths?: string[];
  generatedImagePaths?: string[];
  isFinalQaRound?: boolean;
  signal?: AbortSignal;
}

export interface RoleExecutionResult {
  roleKey: RoleKey;
  modelUsed: string;
  text: string;
  sources: string[];
  toolTrace?: string[];
  generatedImagePath?: string;
  generatedImageAlt?: string;
  generatedVideoPath?: string;
  dataSourceLabel?: string;
  escalated?: boolean;
  durationMs: number;
  directive: HandoffDirective;
  cleanText: string;
}

export interface HandoffJobContext {
  jobId: string;
  region: Region;
  chatId: string;
  chatName?: string;
  channelContext?: ChannelContext;
  originMessageId?: string;
  originSenderOpenId: string;
  bossBrief: string;
  hopsUsed: number;
  maxHops: number;
  qaRetriesUsed: number;
  maxQaRetries: number;
  history: Array<{
    roleKey: RoleKey;
    displayName: string;
    modelUsed: string;
    summary: string;
    generatedImagePath?: string;
  }>;
  lastArtifactText: string;
}
