import { buildCompactProgressReceipt } from "./boss-intents.js";
import { canRoleHandoffTo, ROLE_REGISTRY } from "./registry.js";
import { isRoleKey } from "./role-config.js";
import type {
  HandoffDirective,
  HandoffJobContext,
  RoleDefinition,
  RoleExecutionResult,
  RoleKey,
} from "./types.js";

const HANDOFF_RE = /\[\[\s*HANDOFF\s*:\s*([a-z0-9-]+)\s*(?:\|\s*([\s\S]*?))?\s*\]\]/i;
const VERDICT_PASS_RE = /\[\[\s*VERDICT\s*:\s*PASS\s*\]\]/i;
const VERDICT_BLOCKED_RE = /\[\[\s*VERDICT\s*:\s*BLOCKED\s*(?:\|\s*([\s\S]*?))?\s*\]\]/i;
const VERDICT_REVISE_RE = /\[\[\s*VERDICT\s*:\s*REVISE\s*:\s*([a-z0-9-]+)\s*(?:\|\s*([\s\S]*?))?\s*\]\]/i;

export function parseDirective(
  rawText: string,
  options?: { isQa?: boolean },
): {
  cleanText: string;
  directive: HandoffDirective;
} {
  let directive: HandoffDirective = options?.isQa
    ? { kind: "blocked", instruction: "审查未给出明确裁决，已安全拦停待人工确认。" }
    : { kind: "pass" };

  const blockedMatch = rawText.match(VERDICT_BLOCKED_RE);
  const reviseMatch = rawText.match(VERDICT_REVISE_RE);
  if (blockedMatch) {
    directive = {
      kind: "blocked",
      instruction: blockedMatch[1]?.trim() || "检测到阻断风险，已暂停自动放行。",
    };
  } else if (reviseMatch) {
    const candidate = reviseMatch[1].trim().toLowerCase();
    if (options?.isQa === false) {
      // Only QA roles are authorized to issue rework orders to other departments.
      directive = {
        kind: "blocked",
        instruction: "非审查角色不得发起退回返工指令，已转人工确认。",
      };
    } else if (isRoleKey(candidate)) {
      directive = {
        kind: "revise",
        targetRole: candidate,
        instruction: reviseMatch[2]?.trim() || "请依品质总监修改意见重做。",
      };
    } else {
      directive = {
        kind: "blocked",
        instruction: `退回目标角色「${candidate}」未注册，已安全拦停。`,
      };
    }
  } else if (VERDICT_PASS_RE.test(rawText)) {
    directive = { kind: "pass" };
  } else {
    const handoffMatch = rawText.match(HANDOFF_RE);
    if (handoffMatch) {
      const candidate = handoffMatch[1].trim().toLowerCase();
      if (isRoleKey(candidate)) {
        directive = {
          kind: "handoff",
          targetRole: candidate,
          instruction: handoffMatch[2]?.trim() || "请接续完成上一位同事交付的工作。",
        };
      } else {
        directive = {
          kind: "blocked",
          instruction: `交接目标角色「${candidate}」未注册，已安全拦停。`,
        };
      }
    }
  }

  const cleanText = rawText
    .replace(/\[\[\s*HANDOFF\s*:[\s\S]*?\]\]/gi, "")
    .replace(/\[\[\s*VERDICT\s*:[\s\S]*?\]\]/gi, "")
    .trim();

  return { cleanText, directive };
}

/**
 * Format a visible Lark mention tag. Uses native `<at user_id="ou_...">Name</at>`
 * when the target bot has a real open_id in the organization; otherwise falls back
 * to a clear readable `@Name` label.
 */
export function formatLarkMention(displayName: string, openId?: string): string {
  if (openId && /^ou_[a-zA-Z0-9]+$/.test(openId)) {
    return `<at user_id="${openId}">${displayName}</at>`;
  }
  return `@${displayName}`;
}

export function buildPipelineContextSummary(job: HandoffJobContext): string {
  if (job.history.length === 0) return "";
  return job.history
    .map(
      (h, idx) =>
        `--- 第 ${idx + 1} 棒：${h.displayName}（${h.modelUsed}）---\n${h.summary}`,
    )
    .join("\n\n");
}

export interface HandoffOrchestratorCallbacks {
  roles: Record<RoleKey, RoleDefinition>;
  getOpenId: (roleKey: RoleKey) => string | undefined;
  executeRole: (
    role: RoleDefinition,
    prompt: string,
    job: HandoffJobContext,
    isFinalQaRound: boolean,
  ) => Promise<RoleExecutionResult>;
  publishRoleMessage: (
    role: RoleDefinition,
    result: RoleExecutionResult,
    visibleText: string,
    job: HandoffJobContext,
    meta?: { isCompactReceipt?: boolean; isFinal?: boolean },
  ) => Promise<void>;
  notifySystem?: (text: string, job: HandoffJobContext) => Promise<void>;
}

/**
 * Runs a visible multi-bot AI-to-AI workflow inside one process.
 * Solves Lark/Feishu's platform rule that suppresses bot-to-bot `im.message.receive_v1` events:
 * Bot A visually tags Bot B (`<at user_id="ou_...">`) in the group, while this bus
 * safely triggers Bot B internally with loop guards (`maxHops`, `maxQaRetries`).
 */
export class HandoffOrchestrator {
  constructor(private readonly cb: HandoffOrchestratorCallbacks) {}

  async runChain(params: {
    job: HandoffJobContext;
    startRole: RoleKey;
    initialPrompt: string;
    autoPipeline?: boolean;
  }): Promise<HandoffJobContext> {
    const { job } = params;
    let currentRoleKey: RoleKey | undefined = params.startRole;
    let currentPrompt = params.initialPrompt;

    while (currentRoleKey) {
      if (job.hopsUsed >= job.maxHops) {
        await this.cb.notifySystem?.(
          `⚠️ 分工流程已達安全上限（${job.maxHops} 棒），為避免無限循環已自動暫停，請老闆確認目前產出。`,
          job,
        );
        break;
      }

      const role = this.cb.roles[currentRoleKey];
      const isQa = Boolean(ROLE_REGISTRY[currentRoleKey]?.isQa);
      const isFinalQaRound = isQa && job.qaRetriesUsed >= job.maxQaRetries;

      job.hopsUsed += 1;
      const result = await this.cb.executeRole(role, currentPrompt, job, isFinalQaRound);

      const trimmedArtifact =
        result.cleanText.length > 6000
          ? `${result.cleanText.slice(0, 6000)}\n\n…（长文已截断，完整内容见归档）`
          : result.cleanText;
      job.lastArtifactText = trimmedArtifact;
      job.history.push({
        roleKey: role.key,
        displayName: role.displayName,
        modelUsed: result.modelUsed,
        summary: trimmedArtifact,
        generatedImagePath: result.generatedImagePath,
      });

      // Decide next step (respect autoPipeline or explicit handoff/QA revise)
      let nextRoleKey: RoleKey | undefined;
      let nextPrompt = "";
      let handoffLine = "";

      if (result.directive.kind === "blocked") {
        handoffLine = `\n\n---\n🔴 **已安全拦停（未自动放行）**：${result.directive.instruction || "请老板人工确认。"}`;
      } else if (result.directive.kind === "revise" && result.directive.targetRole) {
        if (job.qaRetriesUsed < job.maxQaRetries) {
          job.qaRetriesUsed += 1;
          nextRoleKey = result.directive.targetRole;
          const targetRole = this.cb.roles[nextRoleKey];
          const mention = formatLarkMention(
            targetRole.displayName,
            this.cb.getOpenId(nextRoleKey),
          );
          handoffLine = `\n\n---\n🔁 **品質總監打回修正（第 ${job.qaRetriesUsed}/${job.maxQaRetries} 輪）**：請 ${mention} 依上述 P0 意見修正並回交複審。`;
          nextPrompt = `【品質總監退件修正｜第 ${job.qaRetriesUsed} 輪】\n${result.directive.instruction}\n\n請保留原本正確的事實與來源，徹底修復問題後直接交付新版，並交回給品質總監複審。`;
        } else {
          handoffLine = `\n\n---\n⚠️ 已完成最多 ${job.maxQaRetries} 輪自動修訂，請老闆審閱上方最終風險提示並拍板。`;
        }
      } else if (
        result.directive.kind === "handoff" &&
        result.directive.targetRole &&
        result.directive.targetRole !== role.key
      ) {
        if (!canRoleHandoffTo(role.key, result.directive.targetRole)) {
          handoffLine = `\n\n---\n🔴 **已拦截非授权交接**：${role.displayName} 无权直接交接给 ${this.cb.roles[result.directive.targetRole].displayName}。`;
        } else if (params.autoPipeline || role.key === "auto-reply") {
          nextRoleKey = result.directive.targetRole;
          const targetRole = this.cb.roles[nextRoleKey];
          const mention = formatLarkMention(
            targetRole.displayName,
            this.cb.getOpenId(nextRoleKey),
          );
          handoffLine = `\n\n---\n➡️ **交接下一棒**：請 ${mention} 接手 — ${result.directive.instruction}`;
          nextPrompt = result.directive.instruction ?? "請接續完成上一位夥伴交付的內容。";
        }
      } else if (
        params.autoPipeline &&
        result.directive.kind === "pass" &&
        role.key !== "qa-director"
      ) {
        // Explicit fallback routing when user asked for full end-to-end pipeline
        // and the model omitted the handoff tag.
        const fallbackChain: Partial<Record<RoleKey, { target: RoleKey; note: string }>> = {
          "topic-scout": {
            target: "copywriter",
            note: "請根據今日首推選題與真實來源，撰寫老闆級 X 推文、Thread 與配圖 Brief。",
          },
          copywriter: {
            target: "visual-designer",
            note: "請依上方配圖 Brief 產生高品質 X 配圖，完成後交由品質總監把關。",
          },
          "visual-designer": {
            target: "qa-director",
            note: "選題、文案與配圖皆已完成，請進行六大老闆滿意度檢核並給最終裁決。",
          },
        };
        const fb = fallbackChain[role.key];
        if (fb) {
          nextRoleKey = fb.target;
          const targetRole = this.cb.roles[nextRoleKey];
          const mention = formatLarkMention(
            targetRole.displayName,
            this.cb.getOpenId(nextRoleKey),
          );
          handoffLine = `\n\n---\n➡️ **自動交接下一棒**：請 ${mention} 接手 — ${fb.note}`;
          nextPrompt = fb.note;
        }
      } else if (role.key === "qa-director" && result.directive.kind === "pass") {
        const bossMention = formatLarkMention("老闆", job.originSenderOpenId);
        handoffLine = `\n\n---\n✅ **流程完成**：已通過品質總監審查，請 ${bossMention} 過目拍板。`;
      }

      let visibleText = `${result.cleanText}${handoffLine}`;
      const isIntermediate = Boolean(nextRoleKey) && Boolean(params.autoPipeline);
      const isFinal = !nextRoleKey;

      // Clean Boss Mode: during multi-bot pipelines, intermediate bots post a crisp
      // 1-2 line handoff receipt (plus any generated image) instead of spamming walls of text.
      // Full working drafts are always preserved in `job.history` and archived to disk.
      if (isIntermediate && nextRoleKey) {
        const targetRole = this.cb.roles[nextRoleKey];
        const mention = formatLarkMention(
          targetRole.displayName,
          this.cb.getOpenId(nextRoleKey),
        );
        const actionLabel =
          result.directive.kind === "revise" ? "依意見修正" : "接手處理";
        visibleText = buildCompactProgressReceipt(
          role.displayName,
          result.cleanText,
          mention,
          actionLabel,
        );
      } else if (role.key === "qa-director" && result.directive.kind === "pass") {
        visibleText = result.cleanText;
      }

      await this.cb.publishRoleMessage(role, result, visibleText, job, {
        isCompactReceipt: isIntermediate,
        isFinal,
      });

      currentRoleKey = nextRoleKey;
      currentPrompt = nextPrompt;
    }

    return job;
  }
}
