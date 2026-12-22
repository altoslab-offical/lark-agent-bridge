import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import type { AgentKind, ApprovalMode } from "./types.js";

export interface PlatformCredentials {
  appId: string;
  appSecret: string;
}

export interface DingTalkConfig {
  clientId: string;
  clientSecret: string;
  robotCode: string;
  cardTemplateId?: string;
  cardContentKey: string;
}

export interface LarkBotInstanceConfig {
  id: string;
  region: "feishu" | "lark";
  appId: string;
  appSecret: string;
  pinnedAgent?: AgentKind;
}

export interface DingTalkBotInstanceConfig {
  id: string;
  config: DingTalkConfig;
  pinnedAgent?: AgentKind;
}

export interface ClaudeConfig {
  enabled: boolean;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  useLocalOAuth: boolean;
  maxTurns?: number;
}

export interface CodexConfig {
  enabled: boolean;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  useLocalOAuth: boolean;
  skipGitRepoCheck: boolean;
}

export interface AppConfig {
  envFilePath: string;
  envFileExists: boolean;
  feishu?: PlatformCredentials;
  lark?: PlatformCredentials;
  dingtalk?: DingTalkConfig;
  larkBots: LarkBotInstanceConfig[];
  dingtalkBots: DingTalkBotInstanceConfig[];
  claude: ClaudeConfig;
  codex: CodexConfig;
  defaultAgent: AgentKind;
  approvalMode: ApprovalMode;
  approvalTimeoutMs: number;
  defaultWorkDir: string;
  allowedWorkDirs: string[];
  allowOpenIds: Set<string>;
  allowAllUsers: boolean;
  groupRequireMention: boolean;
  dataDir: string;
  maxAttachmentBytes: number;
  streamFlushMs: number;
  assistantPersona?: string;
}

export interface ConfigValidationResult {
  errors: string[];
  warnings: string[];
}

function trimEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const val = env[key]?.trim();
  return val ? val : undefined;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) return fallback;
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseCsvList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function parseApprovalMode(value: string | undefined): ApprovalMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "auto" || normalized === "readonly" || normalized === "card") {
    return normalized;
  }
  return "card";
}

function readPlatformCreds(
  env: NodeJS.ProcessEnv,
  appIdKey: string,
  appSecretKey: string,
): PlatformCredentials | undefined {
  const appId = trimEnv(env, appIdKey);
  const appSecret = trimEnv(env, appSecretKey);
  if (appId && appSecret) {
    return { appId, appSecret };
  }
  return undefined;
}

export function loadConfig(envOverrides?: NodeJS.ProcessEnv): AppConfig {
  const sourceEnv: NodeJS.ProcessEnv = envOverrides
    ? { ...envOverrides }
    : (() => {
        const targetEnvFile = process.env.ENV_FILE
          ? path.resolve(expandHomePath(process.env.ENV_FILE))
          : path.resolve(process.cwd(), ".env");
        if (fs.existsSync(targetEnvFile)) {
          dotenv.config({ path: targetEnvFile, override: false, quiet: true });
        }
        return process.env;
      })();

  const envFilePath = sourceEnv.ENV_FILE
    ? path.resolve(expandHomePath(sourceEnv.ENV_FILE))
    : path.resolve(process.cwd(), ".env");
  const envFileExists = fs.existsSync(envFilePath);

  const feishu = readPlatformCreds(sourceEnv, "FEISHU_APP_ID", "FEISHU_APP_SECRET");
  const lark = readPlatformCreds(sourceEnv, "LARK_APP_ID", "LARK_APP_SECRET");

  const feishuClaude = readPlatformCreds(
    sourceEnv,
    "FEISHU_CLAUDE_APP_ID",
    "FEISHU_CLAUDE_APP_SECRET",
  );
  const feishuCodex = readPlatformCreds(
    sourceEnv,
    "FEISHU_CODEX_APP_ID",
    "FEISHU_CODEX_APP_SECRET",
  );
  const larkClaude = readPlatformCreds(
    sourceEnv,
    "LARK_CLAUDE_APP_ID",
    "LARK_CLAUDE_APP_SECRET",
  );
  const larkCodex = readPlatformCreds(
    sourceEnv,
    "LARK_CODEX_APP_ID",
    "LARK_CODEX_APP_SECRET",
  );

  const larkBots: LarkBotInstanceConfig[] = [];
  const pushLarkRegionBots = (
    region: "feishu" | "lark",
    claudeCreds?: PlatformCredentials,
    codexCreds?: PlatformCredentials,
    legacyCreds?: PlatformCredentials,
  ) => {
    if (claudeCreds) {
      larkBots.push({
        id: `${region}:claude`,
        region,
        appId: claudeCreds.appId,
        appSecret: claudeCreds.appSecret,
        pinnedAgent: "claude",
      });
    }
    if (codexCreds) {
      larkBots.push({
        id: `${region}:codex`,
        region,
        appId: codexCreds.appId,
        appSecret: codexCreds.appSecret,
        pinnedAgent: "codex",
      });
    }
    if (legacyCreds) {
      const duplicate =
        claudeCreds?.appId === legacyCreds.appId ||
        codexCreds?.appId === legacyCreds.appId;
      if (!duplicate) {
        if (!claudeCreds && !codexCreds) {
          larkBots.push({
            id: region,
            region,
            appId: legacyCreds.appId,
            appSecret: legacyCreds.appSecret,
          });
        } else if (!claudeCreds && codexCreds) {
          larkBots.push({
            id: `${region}:claude`,
            region,
            appId: legacyCreds.appId,
            appSecret: legacyCreds.appSecret,
            pinnedAgent: "claude",
          });
        } else if (claudeCreds && !codexCreds) {
          larkBots.push({
            id: `${region}:codex`,
            region,
            appId: legacyCreds.appId,
            appSecret: legacyCreds.appSecret,
            pinnedAgent: "codex",
          });
        }
      }
    }
  };
  pushLarkRegionBots("feishu", feishuClaude, feishuCodex, feishu);
  pushLarkRegionBots("lark", larkClaude, larkCodex, lark);

  const readDingTalkConfig = (prefix: string): DingTalkConfig | undefined => {
    const clientId =
      trimEnv(sourceEnv, `${prefix}_CLIENT_ID`) ??
      trimEnv(sourceEnv, `${prefix}_APP_KEY`);
    const clientSecret =
      trimEnv(sourceEnv, `${prefix}_CLIENT_SECRET`) ??
      trimEnv(sourceEnv, `${prefix}_APP_SECRET`);
    if (!clientId || !clientSecret) return undefined;
    return {
      clientId,
      clientSecret,
      robotCode: trimEnv(sourceEnv, `${prefix}_ROBOT_CODE`) ?? clientId,
      cardTemplateId:
        trimEnv(sourceEnv, `${prefix}_CARD_TEMPLATE_ID`) ??
        trimEnv(sourceEnv, "DINGTALK_CARD_TEMPLATE_ID"),
      cardContentKey:
        trimEnv(sourceEnv, `${prefix}_CARD_CONTENT_KEY`) ??
        trimEnv(sourceEnv, "DINGTALK_CARD_CONTENT_KEY") ??
        "markdown",
    };
  };

  const dingtalk = readDingTalkConfig("DINGTALK");
  const dingtalkClaude = readDingTalkConfig("DINGTALK_CLAUDE");
  const dingtalkCodex = readDingTalkConfig("DINGTALK_CODEX");

  const dingtalkBots: DingTalkBotInstanceConfig[] = [];
  if (dingtalkClaude) {
    dingtalkBots.push({
      id: "dingtalk:claude",
      config: dingtalkClaude,
      pinnedAgent: "claude",
    });
  }
  if (dingtalkCodex) {
    dingtalkBots.push({
      id: "dingtalk:codex",
      config: dingtalkCodex,
      pinnedAgent: "codex",
    });
  }
  if (dingtalk) {
    const duplicate =
      dingtalkClaude?.clientId === dingtalk.clientId ||
      dingtalkCodex?.clientId === dingtalk.clientId;
    if (!duplicate) {
      if (!dingtalkClaude && !dingtalkCodex) {
        dingtalkBots.push({ id: "dingtalk", config: dingtalk });
      } else if (!dingtalkClaude && dingtalkCodex) {
        dingtalkBots.push({
          id: "dingtalk:claude",
          config: dingtalk,
          pinnedAgent: "claude",
        });
      } else if (dingtalkClaude && !dingtalkCodex) {
        dingtalkBots.push({
          id: "dingtalk:codex",
          config: dingtalk,
          pinnedAgent: "codex",
        });
      }
    }
  }

  const claudeApiKey = trimEnv(sourceEnv, "ANTHROPIC_API_KEY");
  const claudeUseLocalOAuth = parseBool(sourceEnv.CLAUDE_USE_LOCAL_OAUTH, false);
  const claudeMaxTurnsRaw = trimEnv(sourceEnv, "CLAUDE_MAX_TURNS");
  const claudeMaxTurns = claudeMaxTurnsRaw
    ? parsePositiveInt(claudeMaxTurnsRaw, 25)
    : undefined;

  const claude: ClaudeConfig = {
    enabled: Boolean(claudeApiKey || claudeUseLocalOAuth),
    apiKey: claudeApiKey,
    baseUrl: trimEnv(sourceEnv, "ANTHROPIC_BASE_URL"),
    model: trimEnv(sourceEnv, "CLAUDE_MODEL"),
    useLocalOAuth: claudeUseLocalOAuth,
    maxTurns: claudeMaxTurns,
  };

  const codexApiKey =
    trimEnv(sourceEnv, "OPENAI_API_KEY") ?? trimEnv(sourceEnv, "CODEX_API_KEY");
  const codexUseLocalOAuth = parseBool(sourceEnv.CODEX_USE_LOCAL_OAUTH, false);

  const codex: CodexConfig = {
    enabled: Boolean(codexApiKey || codexUseLocalOAuth),
    apiKey: codexApiKey,
    baseUrl:
      trimEnv(sourceEnv, "OPENAI_BASE_URL") ??
      trimEnv(sourceEnv, "CODEX_BASE_URL"),
    model: trimEnv(sourceEnv, "CODEX_MODEL"),
    useLocalOAuth: codexUseLocalOAuth,
    skipGitRepoCheck: parseBool(sourceEnv.CODEX_SKIP_GIT_REPO_CHECK, true),
  };

  const requestedDefaultAgent = trimEnv(sourceEnv, "DEFAULT_AGENT")?.toLowerCase();
  let defaultAgent: AgentKind = "claude";
  if (requestedDefaultAgent === "codex" && (codex.enabled || !claude.enabled)) {
    defaultAgent = "codex";
  } else if (requestedDefaultAgent === "claude" && (claude.enabled || !codex.enabled)) {
    defaultAgent = "claude";
  } else if (!claude.enabled && codex.enabled) {
    defaultAgent = "codex";
  }

  const defaultWorkDirRaw = trimEnv(sourceEnv, "DEFAULT_WORK_DIR") ?? process.cwd();
  const defaultWorkDir = path.resolve(expandHomePath(defaultWorkDirRaw));

  const allowedDirsRaw = parseCsvList(sourceEnv.ALLOWED_WORK_DIRS);
  const allowedWorkDirs =
    allowedDirsRaw.length > 0
      ? allowedDirsRaw.map((dir) => path.resolve(expandHomePath(dir)))
      : [defaultWorkDir];

  const allowOpenIds = new Set(parseCsvList(sourceEnv.ALLOW_OPEN_IDS));
  const allowAllUsers = parseBool(sourceEnv.ALLOW_ALL_USERS, false);
  const groupRequireMention = parseBool(sourceEnv.GROUP_REQUIRE_MENTION, true);

  const dataDirRaw = trimEnv(sourceEnv, "DATA_DIR") ?? "./data";
  const dataDir = path.resolve(expandHomePath(dataDirRaw));

  const firstFeishu = larkBots.find((b) => b.region === "feishu");
  const firstLark = larkBots.find((b) => b.region === "lark");

  return {
    envFilePath,
    envFileExists,
    feishu: feishu ?? (firstFeishu ? { appId: firstFeishu.appId, appSecret: firstFeishu.appSecret } : undefined),
    lark: lark ?? (firstLark ? { appId: firstLark.appId, appSecret: firstLark.appSecret } : undefined),
    dingtalk: dingtalk ?? dingtalkBots[0]?.config,
    larkBots,
    dingtalkBots,
    claude,
    codex,
    defaultAgent,
    approvalMode: parseApprovalMode(sourceEnv.APPROVAL_MODE),
    approvalTimeoutMs: parsePositiveInt(
      sourceEnv.APPROVAL_TIMEOUT_MS,
      5 * 60 * 1000,
    ),
    defaultWorkDir,
    allowedWorkDirs,
    allowOpenIds,
    allowAllUsers,
    groupRequireMention,
    dataDir,
    maxAttachmentBytes: parsePositiveInt(
      sourceEnv.MAX_ATTACHMENT_BYTES,
      15 * 1024 * 1024,
    ),
    streamFlushMs: parsePositiveInt(sourceEnv.STREAM_FLUSH_MS, 250),
    assistantPersona: trimEnv(sourceEnv, "ASSISTANT_PERSONA"),
  };
}

export function validateConfig(cfg: AppConfig): ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (cfg.larkBots.length === 0 && cfg.dingtalkBots.length === 0) {
    errors.push(
      "至少需要設定一組平台憑證：FEISHU_APP_ID/FEISHU_CLAUDE_APP_ID、LARK_APP_ID/LARK_CLAUDE_APP_ID 或 DINGTALK_CLIENT_ID/DINGTALK_CLAUDE_CLIENT_ID。",
    );
  }

  if (!cfg.claude.enabled && !cfg.codex.enabled) {
    errors.push(
      "至少需要啟用一個 AI 引擎：ANTHROPIC_API_KEY（或 CLAUDE_USE_LOCAL_OAUTH=true）或 OPENAI_API_KEY（或 CODEX_USE_LOCAL_OAUTH=true）。",
    );
  }

  if (cfg.allowOpenIds.size === 0 && !cfg.allowAllUsers) {
    warnings.push(
      "ALLOW_OPEN_IDS 尚未設定（目前為 Bootstrap 模式）：僅允許 /whoami 取得 open_id，其他指令會被拒絕。",
    );
  }

  if (cfg.allowAllUsers) {
    warnings.push(
      "ALLOW_ALL_USERS=true 已啟用！任何能私聊或在群組 @Bot 的人都可以操作本機工作區，請確認是否符合預期。",
    );
  }

  if (!fs.existsSync(cfg.defaultWorkDir)) {
    warnings.push(`DEFAULT_WORK_DIR 不存在：${cfg.defaultWorkDir}`);
  } else {
    try {
      if (!fs.statSync(cfg.defaultWorkDir).isDirectory()) {
        warnings.push(`DEFAULT_WORK_DIR 不是資料夾：${cfg.defaultWorkDir}`);
      }
    } catch {
      warnings.push(`無法讀取 DEFAULT_WORK_DIR：${cfg.defaultWorkDir}`);
    }
  }

  return { errors, warnings };
}

const SAFE_BASE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
] as const;

/**
 * Build a minimal environment for Claude/Codex child processes.
 * Intentionally excludes Feishu/Lark secrets and the other AI provider's key.
 */
export function buildSanitizedAgentEnv(
  target: AgentKind,
  cfg: AppConfig,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = hostEnv[key];
    if (typeof val === "string" && val.length > 0) {
      result[key] = val;
    }
  }

  if (target === "claude") {
    if (cfg.claude.apiKey) {
      result.ANTHROPIC_API_KEY = cfg.claude.apiKey;
    }
    if (cfg.claude.baseUrl) {
      result.ANTHROPIC_BASE_URL = cfg.claude.baseUrl;
    }
  } else {
    if (cfg.codex.apiKey) {
      result.OPENAI_API_KEY = cfg.codex.apiKey;
    }
    if (cfg.codex.baseUrl) {
      result.OPENAI_BASE_URL = cfg.codex.baseUrl;
    }
  }

  return result;
}
