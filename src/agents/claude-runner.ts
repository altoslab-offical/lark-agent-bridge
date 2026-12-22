import {
  query,
  type CanUseTool,
  type Options,
  type PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import { buildSanitizedAgentEnv, type AppConfig } from "../config.js";
import { isDestructiveBashCommand } from "../security.js";
import type { AgentRunner, AgentRunnerContext, AgentRunResult } from "../types.js";
import { buildAssistantSystemPrompt } from "./assistant-persona.js";

const READ_ONLY_TOOLS = new Set([
  "Read",
  "Glob",
  "Grep",
  "LS",
  "WebSearch",
  "WebFetch",
  "TodoRead",
  "TodoWrite",
  "ToolSearch",
]);

function summarizeToolCall(
  toolName: string,
  input: Record<string, unknown>,
): string {
  if (toolName === "Bash" && typeof input.command === "string") {
    const cmd = input.command.replace(/\s+/g, " ").trim();
    return `執行指令：\`${cmd.length > 100 ? `${cmd.slice(0, 100)}...` : cmd}\``;
  }
  if (
    (toolName === "Edit" ||
      toolName === "Write" ||
      toolName === "MultiEdit" ||
      toolName === "NotebookEdit") &&
    typeof input.file_path === "string"
  ) {
    return `修改檔案：\`${input.file_path}\``;
  }
  return `呼叫工具：\`${toolName}\``;
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (err instanceof Error) {
    return err.name === "AbortError" || /abort/i.test(err.message);
  }
  return false;
}

export class ClaudeRunner implements AgentRunner {
  constructor(private readonly config: AppConfig) {}

  async run(ctx: AgentRunnerContext): Promise<AgentRunResult> {
    if (!this.config.claude.enabled) {
      throw new Error(
        "Claude 尚未啟用。請在 `.env` 設定 `ANTHROPIC_API_KEY`（或 `CLAUDE_USE_LOCAL_OAUTH=true`）。",
      );
    }

    const abortController = new AbortController();
    const onExternalAbort = () => abortController.abort(ctx.signal.reason);
    if (ctx.signal.aborted) {
      return { text: "", aborted: true };
    }
    ctx.signal.addEventListener("abort", onExternalAbort, { once: true });

    const canUseTool: CanUseTool = async (
      toolName: string,
      input: Record<string, unknown>,
      options,
    ): Promise<PermissionResult> => {
      if (READ_ONLY_TOOLS.has(toolName)) {
        return { behavior: "allow", updatedInput: input };
      }

      if (ctx.approvalMode === "readonly") {
        return {
          behavior: "deny",
          message:
            "目前處於 readonly 唯讀模式，禁止寫檔或執行非唯讀工具。可用 `/mode card` 或 `/mode auto` 切換。",
        };
      }

      const command =
        toolName === "Bash" && typeof input.command === "string"
          ? input.command
          : "";
      const isDestructive = command ? isDestructiveBashCommand(command) : false;

      if (ctx.approvalMode === "auto" && !isDestructive) {
        return { behavior: "allow", updatedInput: input };
      }

      if (!ctx.requestApproval) {
        return {
          behavior: "deny",
          message: isDestructive
            ? "偵測到高風險指令且無法送出審批卡片，已拒絕執行。"
            : "需要互動審批，但目前沒有可用的審批管道。",
        };
      }

      const decision = await ctx.requestApproval({
        toolName,
        input,
        summary: isDestructive
          ? `⚠️ 高風險指令 — ${summarizeToolCall(toolName, input)}`
          : summarizeToolCall(toolName, input),
        signal: options.signal,
      });

      if (decision.approved) {
        return { behavior: "allow", updatedInput: input };
      }

      return {
        behavior: "deny",
        message: decision.reason ?? "使用者已拒絕執行此工具。",
      };
    };

    const activeModel = ctx.session.claudeModel ?? this.config.claude.model;
    const systemPrompt = buildAssistantSystemPrompt({
      agent: "claude",
      model: activeModel ?? "SDK 預設模型",
      region: ctx.session.region,
      approvalMode: ctx.approvalMode,
      cwd: ctx.session.cwd,
      customPersona: this.config.assistantPersona,
    });

    const sdkOptions: Options = {
      cwd: ctx.session.cwd,
      model: activeModel,
      resume: ctx.session.claudeSessionId,
      includePartialMessages: true,
      permissionMode: "default",
      systemPrompt,
      // Do not load host ~/.claude/CLAUDE.md or private user skills into shared team chats.
      settingSources: [],
      abortController,
      env: buildSanitizedAgentEnv("claude", this.config),
      canUseTool,
    };

    if (this.config.claude.maxTurns) {
      sdkOptions.maxTurns = this.config.claude.maxTurns;
    }

    let sessionId = ctx.session.claudeSessionId;
    let output = "";
    let finalResultText = "";
    let costUsd: number | undefined;
    let durationMs: number | undefined;

    try {
      const stream = query({
        prompt: ctx.prompt,
        options: sdkOptions,
      });

      for await (const msg of stream) {
        if (ctx.signal.aborted) {
          return { text: output, sessionId, aborted: true };
        }

        if (msg.type === "system" && msg.subtype === "init") {
          sessionId = msg.session_id || sessionId;
          continue;
        }

        if (msg.type === "stream_event") {
          if (msg.session_id) sessionId = msg.session_id;
          const ev = msg.event;
          if (
            ev.type === "content_block_delta" &&
            ev.delta.type === "text_delta" &&
            ev.delta.text
          ) {
            output += ev.delta.text;
            ctx.onUpdate(output);
          } else if (
            ev.type === "content_block_start" &&
            ev.content_block.type === "tool_use"
          ) {
            const label = `\n\n> 🔧 呼叫 \`${ev.content_block.name}\`...\n\n`;
            output += label;
            ctx.onUpdate(output);
          }
          continue;
        }

        if (msg.type === "result") {
          if (msg.session_id) sessionId = msg.session_id;
          durationMs = msg.duration_ms;
          costUsd = msg.total_cost_usd;
          if (msg.subtype === "success") {
            finalResultText = msg.result ?? "";
          } else {
            const errLines =
              "errors" in msg && Array.isArray(msg.errors)
                ? msg.errors.join("\n")
                : msg.subtype;
            throw new Error(`Claude 執行異常（${msg.subtype}）：${errLines}`);
          }
        }
      }

      const text = output.trim() ? output : finalResultText;
      return {
        text: text || "(無輸出)",
        sessionId,
        costUsd,
        durationMs,
      };
    } catch (err) {
      if (isAbortError(err, ctx.signal)) {
        return { text: output, sessionId, aborted: true };
      }
      throw err;
    } finally {
      ctx.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
