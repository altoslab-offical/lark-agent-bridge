import {
  Codex,
  type ThreadEvent,
  type ThreadItem,
  type ThreadOptions,
} from "@openai/codex-sdk";
import { buildSanitizedAgentEnv, type AppConfig } from "../config.js";
import type { AgentRunner, AgentRunnerContext, AgentRunResult } from "../types.js";
import { buildAssistantSystemPrompt } from "./assistant-persona.js";

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (err instanceof Error) {
    return err.name === "AbortError" || /abort/i.test(err.message);
  }
  return false;
}

function formatItemNote(item: ThreadItem, phase: "started" | "completed"): string | null {
  if (item.type === "command_execution") {
    const cmd = item.command.replace(/\s+/g, " ").trim();
    const shortCmd = cmd.length > 100 ? `${cmd.slice(0, 100)}...` : cmd;
    if (phase === "started") {
      return `> 💻 執行：\`${shortCmd}\``;
    }
    const exitInfo =
      item.exit_code !== undefined ? ` (exit ${item.exit_code})` : "";
    return `> ✅ 完成：\`${shortCmd}\`${exitInfo}`;
  }

  if (item.type === "file_change" && phase === "completed") {
    const summary = item.changes
      .slice(0, 5)
      .map((c) => `${c.kind} \`${c.path}\``)
      .join(", ");
    const extra =
      item.changes.length > 5 ? ` 等 ${item.changes.length} 檔` : "";
    return `> 📝 檔案變更：${summary}${extra}`;
  }

  return null;
}

export class CodexRunner implements AgentRunner {
  private readonly clients = new Map<string, Codex>();

  constructor(private readonly config: AppConfig) {}

  private getClient(developerInstructions: string): Codex {
    const existing = this.clients.get(developerInstructions);
    if (existing) return existing;
    const client = new Codex({
      apiKey: this.config.codex.apiKey,
      baseUrl: this.config.codex.baseUrl,
      env: buildSanitizedAgentEnv("codex", this.config),
      config: {
        developer_instructions: developerInstructions,
      },
    });
    if (this.clients.size >= 8) {
      const oldestKey = this.clients.keys().next().value;
      if (oldestKey !== undefined) this.clients.delete(oldestKey);
    }
    this.clients.set(developerInstructions, client);
    return client;
  }

  async run(ctx: AgentRunnerContext): Promise<AgentRunResult> {
    if (!this.config.codex.enabled) {
      throw new Error(
        "Codex 尚未啟用。請在 `.env` 設定 `OPENAI_API_KEY`（或 `CODEX_USE_LOCAL_OAUTH=true`）。",
      );
    }

    if (ctx.signal.aborted) {
      return { text: "", aborted: true };
    }

    const activeModel = ctx.session.codexModel ?? this.config.codex.model;
    const developerInstructions = buildAssistantSystemPrompt({
      agent: "codex",
      model: activeModel ?? "SDK 預設模型",
      region: ctx.session.region,
      approvalMode: ctx.approvalMode,
      cwd: ctx.session.cwd,
      customPersona: this.config.assistantPersona,
    });

    const threadOptions: ThreadOptions = {
      workingDirectory: ctx.session.cwd,
      model: activeModel,
      // Non-interactive SDK execution cannot block on terminal approvals.
      // Sandbox mode enforces write boundaries cleanly.
      sandboxMode:
        ctx.approvalMode === "readonly" ? "read-only" : "workspace-write",
      approvalPolicy: "never",
      skipGitRepoCheck: this.config.codex.skipGitRepoCheck,
    };

    const codex = this.getClient(developerInstructions);
    const thread = ctx.session.codexThreadId
      ? codex.resumeThread(ctx.session.codexThreadId, threadOptions)
      : codex.startThread(threadOptions);

    let threadId = ctx.session.codexThreadId;
    const completedBlocks: string[] = [];
    const activeMessageText = new Map<string, string>();
    const startedAt = Date.now();

    const renderText = (): string => {
      const active = Array.from(activeMessageText.values()).filter(Boolean);
      return [...completedBlocks, ...active].join("\n\n");
    };

    try {
      const { events } = await thread.runStreamed(ctx.prompt, {
        signal: ctx.signal,
      });

      for await (const ev of events as AsyncGenerator<ThreadEvent>) {
        if (ctx.signal.aborted) {
          return { text: renderText(), sessionId: threadId, aborted: true };
        }

        switch (ev.type) {
          case "thread.started":
            threadId = ev.thread_id || threadId;
            break;

          case "item.started": {
            const note = formatItemNote(ev.item, "started");
            if (note) {
              completedBlocks.push(note);
              ctx.onUpdate(renderText());
            }
            break;
          }

          case "item.updated": {
            if (ev.item.type === "agent_message" && ev.item.text) {
              activeMessageText.set(ev.item.id, ev.item.text);
              ctx.onUpdate(renderText());
            }
            break;
          }

          case "item.completed": {
            if (ev.item.type === "agent_message") {
              activeMessageText.delete(ev.item.id);
              if (ev.item.text) {
                completedBlocks.push(ev.item.text);
                ctx.onUpdate(renderText());
              }
            } else {
              const note = formatItemNote(ev.item, "completed");
              if (note) {
                completedBlocks.push(note);
                ctx.onUpdate(renderText());
              }
            }
            break;
          }

          case "turn.failed":
            throw new Error(`Codex 執行失敗：${ev.error.message}`);

          case "error":
            throw new Error(`Codex 串流錯誤：${ev.message}`);

          default:
            break;
        }
      }

      if (thread.id) {
        threadId = thread.id;
      }

      return {
        text: renderText() || "(無輸出)",
        sessionId: threadId,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (isAbortError(err, ctx.signal)) {
        return { text: renderText(), sessionId: threadId, aborted: true };
      }
      throw err;
    }
  }
}
