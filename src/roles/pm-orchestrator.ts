import { ROLE_REGISTRY } from "./registry.js";
import type {
  ChannelContext,
  RoleDefinition,
  RoleExecutionResult,
  RoleKey,
} from "./types.js";

export interface GroupRoster {
  channel: ChannelContext;
  label: string;
  positioning: string;
  kpi: string;
  members: RoleKey[];
  qaRequired: boolean;
  sensitiveIsolation: boolean;
}

/**
 * Explicit group positioning, KPIs, and strict specialist allowlist.
 * `group-pm` may ONLY dispatch specialists listed in the active group's roster.
 */
export const GROUP_ROSTERS: Record<ChannelContext, GroupRoster> = {
  twitter: {
    channel: "twitter",
    label: "推特 经营",
    positioning: "老板个人/公司 X(Twitter) 主账号增长与品牌声量阵地（面向海外与华语科技创投圈）",
    kpi: "高转发率、强反共识观点、零 AI 味、零事实翻车、图配文完整可直发",
    members: ["topic-scout", "copywriter", "visual-designer", "auto-reply", "qa-director"],
    qaRequired: true,
    sensitiveIsolation: false,
  },
  overseas: {
    channel: "overseas",
    label: "海外信息收集",
    positioning: "每日早晚＋随叫随到的海外 AI / 科技 / 创投实时情报雷达（给高层决策用）",
    kpi: "30秒看完重点、真实来源 URL、严格区分官方实锤 vs 未证实传闻、说清对我们的商业意义",
    members: ["topic-scout", "qa-director"],
    qaRequired: false,
    sensitiveIsolation: false,
  },
  threads: {
    channel: "threads",
    label: "Threads 经营",
    positioning: "高互动、接地气、机智不油腻的社群阵地（靠神回复和短观点涨粉引流）",
    kpi: "1句好笑不尴尬、严避政治/对立/网暴红线、短平快适合评论区盖楼",
    members: ["patrol-humor", "copywriter", "visual-designer", "qa-director"],
    qaRequired: true,
    sensitiveIsolation: false,
  },
  xhs: {
    channel: "xhs",
    label: "小红书经营",
    positioning: "高点击封面＋高收藏干货＋零限流违禁词的内容获客阵地",
    kpi: "标题≤20字勾子强、正文短点易收藏、自动替换违禁词、竖版 3:4/2:3 封面高清",
    members: ["topic-scout", "copywriter", "visual-designer", "qa-director"],
    qaRequired: true,
    sensitiveIsolation: false,
  },
  youtube: {
    channel: "youtube",
    label: "YouTube 自动经营",
    positioning: "高留存视频企划、口播脚本、分镜 Prompt、字幕规格与短视频出片阵地",
    kpi: "0-8秒强钩子、统计口径严禁偷换、封面缩略图大字高对比、开拍包可直接执行",
    members: ["topic-scout", "youtube-script", "visual-designer", "qa-director"],
    qaRequired: true,
    sensitiveIsolation: false,
  },
  douyin: {
    channel: "douyin",
    label: "抖音经营",
    positioning: "节奏紧凑、前 3 秒留存导向的短视频策划阵地",
    kpi: "前 3 秒钩子强、口语顺口、零违禁词、明确镜头与标题方向",
    members: ["topic-scout", "youtube-script", "copywriter", "visual-designer", "qa-director"],
    qaRequired: true,
    sensitiveIsolation: false,
  },
  accounting: {
    channel: "accounting",
    label: "会计部门",
    positioning: "公司内部财务核算、工资社保测算、进支出记账、重复报销与诈骗拦截阵地（高度敏感）",
    kpi: "程序精确算账、分币种不乱加、重复单与异常个人账户秒拦、凭证核对清晰",
    members: ["accountant"],
    qaRequired: false,
    sensitiveIsolation: true,
  },
  legal: {
    channel: "legal",
    label: "法务部门",
    positioning: "合同审查、双向 NDA/合作合同起草、风险红黄绿灯把关阵地（高度敏感）",
    kpi: "抓全核心坑点、明确区分法定底线 vs 谈判建议、直接给可复制替换条款",
    members: ["legal-counsel"],
    qaRequired: false,
    sensitiveIsolation: true,
  },
};

export interface PmPlanStep {
  role: RoleKey;
  task: string;
  why?: string;
}

export interface PmPlan {
  mode: "delegate" | "direct" | "needs_info" | "blocked";
  reasoning: string;
  steps: PmPlanStep[];
  directReply?: string;
  missingFields?: string[];
  rejectedRoles?: string[];
}

/**
 * Intersects group roster allowlist with explicitly mounted role keys.
 * Fails closed (`[]`) when `mountedRoleKeys` is explicitly provided as empty!
 */
export function getEffectiveRosterMembers(
  channel: ChannelContext,
  mountedRoleKeys?: RoleKey[],
): RoleKey[] {
  const roster = GROUP_ROSTERS[channel];
  if (!roster) return [];
  if (mountedRoleKeys === undefined) {
    return [...roster.members];
  }
  if (mountedRoleKeys.length === 0) {
    return [];
  }
  const allowedSet = new Set(mountedRoleKeys);
  return roster.members.filter((m) => allowedSet.has(m));
}

export function formatGroupRosterForPrompt(
  channel: ChannelContext,
  allowedMembers: RoleKey[],
): string {
  const roster = GROUP_ROSTERS[channel] ?? GROUP_ROSTERS.twitter;
  const lines = [
    `【本群定位与总负责人职责】`,
    `- 群组：${roster.label}（场景：${roster.channel}）`,
    `- 定位：${roster.positioning}`,
    `- 验收 KPI：${roster.kpi}`,
    `- 敏感隔离：${roster.sensitiveIsolation ? "是（严禁外泄或跨部门转交社媒/外部角色）" : "否"}`,
    `- 是否强制 QA 把关：${roster.qaRequired ? "是（凡产出了文案/配图/脚本等多步任务，收尾必须经 qa-director 审查）" : "否"}`,
    `- **本群当前唯一可调度的同事清单（绝不可调用清单外的角色！）**：`,
  ];
  for (const key of allowedMembers) {
    const meta = ROLE_REGISTRY[key];
    lines.push(
      `  - \`${key}\`（${meta.displayName}｜模型 ${meta.model}｜风险 ${meta.riskLevel}）：${meta.description}`,
    );
  }
  return lines.join("\n");
}

const CREATIVE_ROLES = new Set<RoleKey>(["copywriter", "visual-designer", "youtube-script"]);

/**
 * Strictly parses and enforces `group-pm`'s JSON plan:
 * - Rejects unknown or unauthorized roles outside `allowedMembers`
 * - Reserves the final slot for `qa-director` when `qaRequired` is true and creative work runs
 * - Blocks if `qaRequired` is true for creative work but `qa-director` is unavailable
 * - Fails closed to `blocked` on malformed JSON or empty unauthorized plans
 */
export function parsePmPlan(
  rawText: string,
  allowedMembers: RoleKey[],
  options?: { qaRequired?: boolean; maxSteps?: number },
): PmPlan {
  const maxSteps = options?.maxSteps ?? 5;
  const allowedSet = new Set<RoleKey>(allowedMembers);
  const jsonMatch =
    rawText.match(/```json\s*([\s\S]*?)```/i) ??
    rawText.match(/(\{[\s\S]*"mode"[\s\S]*\})/);

  if (!jsonMatch) {
    return {
      mode: "blocked",
      reasoning: "未能生成合规的执行计划，已安全拦停。",
      steps: [],
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonMatch[1].trim()) as Record<string, unknown>;
  } catch {
    return {
      mode: "blocked",
      reasoning: "执行计划格式异常，已安全拦停。",
      steps: [],
    };
  }

  const mode = parsed.mode;
  const reasoning = typeof parsed.reasoning === "string" ? parsed.reasoning.trim() : "";
  const directReply = typeof parsed.directReply === "string" ? parsed.directReply.trim() : undefined;
  const missingFields = Array.isArray(parsed.missingFields)
    ? parsed.missingFields.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : undefined;

  if (mode === "direct" || mode === "needs_info" || mode === "blocked") {
    return { mode, reasoning, steps: [], directReply, missingFields };
  }
  if (mode !== "delegate") {
    return {
      mode: "blocked",
      reasoning: `未知调度模式：${String(mode)}`,
      steps: [],
    };
  }

  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
  const validSteps: PmPlanStep[] = [];
  const rejectedRoles: string[] = [];

  for (const s of rawSteps) {
    if (!s || typeof s !== "object") continue;
    const obj = s as Record<string, unknown>;
    const roleStr = typeof obj.role === "string" ? obj.role.trim().toLowerCase() : "";
    const task = typeof obj.task === "string" ? obj.task.trim() : "";
    const why = typeof obj.why === "string" ? obj.why.trim() : undefined;
    if (!roleStr || !task) continue;
    if (!allowedSet.has(roleStr as RoleKey)) {
      rejectedRoles.push(roleStr);
      continue;
    }
    const roleKey = roleStr as RoleKey;
    if (validSteps.length > 0 && validSteps[validSteps.length - 1].role === roleKey) {
      continue;
    }
    validSteps.push({ role: roleKey, task, why });
    if (validSteps.length >= maxSteps) break;
  }

  if (validSteps.length === 0) {
    return {
      mode: "blocked",
      reasoning:
        rejectedRoles.length > 0
          ? `拒绝跨群或未授权调度：${rejectedRoles.join(", ")}`
          : "未规划出任何有效执行步骤。",
      steps: [],
      rejectedRoles,
    };
  }

  // Hard QA gate enforcement: never silently bypass or truncate QA!
  const hasCreative = validSteps.some((s) => CREATIVE_ROLES.has(s.role));
  if (options?.qaRequired && hasCreative) {
    if (!allowedSet.has("qa-director")) {
      return {
        mode: "blocked",
        reasoning: "本群审核专员暂不可用，成品未经审核，已拦停交付。",
        steps: [],
      };
    }
    const lastIsQa = validSteps[validSteps.length - 1].role === "qa-director";
    if (!lastIsQa) {
      if (validSteps.length >= maxSteps) {
        // Reserve the final slot for QA rather than silently skipping QA!
        validSteps.splice(maxSteps - 1);
      }
      validSteps.push({
        role: "qa-director",
        task: "对照本群定位与 KPI，逐项盲审前面产出的文案、来源真实性与配图质量；无硬伤输出 [[VERDICT:PASS]]，有硬伤明确打回或拦停。",
        why: "最终核对把关",
      });
    }
  }

  return {
    mode: "delegate",
    reasoning,
    steps: validSteps,
    rejectedRoles: rejectedRoles.length > 0 ? rejectedRoles : undefined,
  };
}

export interface GroupPmRunParams {
  bossBrief: string;
  channelContext: ChannelContext;
  chatName?: string;
  chatHistory?: string;
  memoryContext?: string;
  ledgerSnapshot?: string;
  attachmentPaths?: string[];
  allowedMembers: RoleKey[];
  roles: Record<RoleKey, RoleDefinition>;
  executeRole: (input: {
    role: RoleDefinition;
    prompt: string;
    bossBrief: string;
    transcriptContext?: string;
    generatedImagePaths?: string[];
    isFinalQaRound?: boolean;
  }) => Promise<RoleExecutionResult>;
  onProgress?: (statusText: string, stepIndex: number, totalSteps: number) => Promise<void>;
  signal?: AbortSignal;
}

export interface GroupPmRunResult {
  plan: PmPlan;
  stepResults: RoleExecutionResult[];
  executedRoles: RoleKey[];
  finalText: string;
  finalStatus: "pass" | "revise" | "blocked" | "normal";
  generatedImagePaths: string[];
  generatedVideoPaths: string[];
  sources: string[];
  toolTrace: string[];
  durationMs: number;
}

function friendlyProgressForRole(roleKey: RoleKey): string {
  switch (roleKey) {
    case "topic-scout":
      return "正在核对最新公开来源和发布时间…";
    case "copywriter":
    case "patrol-humor":
    case "auto-reply":
      return "素材齐了，正在起草定稿内容…";
    case "visual-designer":
      return "文案好了，正在出图…";
    case "youtube-script":
      return "正在整理脚本与分镜方案…";
    case "qa-director":
      return "成品好了，正在做最终核对…";
    case "accountant":
      return "正在逐笔核对账目与异常风险…";
    case "legal-counsel":
      return "正在逐条检查合同条款与风险…";
    default:
      return "正在处理中，马上给您结果…";
  }
}

/**
 * Orchestrates a complete boss request through `group-pm` (`claude-opus-5-6`):
 * - Hard fail-closed roster isolation (empty mounted list -> blocked)
 * - Sensitive groups (`accounting`, `legal`) cannot bypass specialists via `mode: "direct"`
 * - Mandatory QA gate when `qaRequired` is true; old PASS invalidates on rework
 * - Rejected/revised media are NEVER uploaded or returned to the boss
 * - On `blocked`, skips LLM synthesis and delivers specialist's exact warning verbatim
 */
export class GroupPmOrchestrator {
  async run(params: GroupPmRunParams): Promise<GroupPmRunResult> {
    const startedAt = Date.now();
    const roster = GROUP_ROSTERS[params.channelContext];
    if (!roster || params.allowedMembers.length === 0) {
      return {
        plan: {
          mode: "blocked",
          reasoning: "本群当前没有可调度的授权专员，已安全拦停。",
          steps: [],
        },
        stepResults: [],
        executedRoles: [],
        finalText: "老板，本群目前没有可调度的授权专员，为避免误操作已先暂停。",
        finalStatus: "blocked",
        generatedImagePaths: [],
        generatedVideoPaths: [],
        sources: [],
        toolTrace: ["pm:blocked_empty_roster"],
        durationMs: Date.now() - startedAt,
      };
    }

    const pmRole = params.roles["group-pm"];
    const rosterBlock = formatGroupRosterForPrompt(params.channelContext, params.allowedMembers);

    await params.onProgress?.("收到，我来处理。", 0, 1);

    // Phase 1: PM Planning (Claude Opus 5.6)
    const planPrompt = [
      rosterBlock,
      "",
      "【当前任务阶段：拆解与派单】",
      "请以顶级产品经理兼幕僚长思维，先判断最小足够团队（能1人搞定不拉4人），再**只输出一个 ```json 区块**（不要长篇解释）：",
      "```json",
      `{ "mode": "delegate", "reasoning": "<一句话为什么这样安排>", "steps": [ { "role": "<必须在上方清单内的roleKey>", "task": "<具体清晰、可直接执行的交办指令，完整保留老板所有要求>", "why": "<本步目标>" } ] }`,
      "```",
      roster.sensitiveIsolation
        ? "⚠️ 本群属敏感隔离部门，**严禁使用 `mode: \"direct\"`**，所有业务请求必须交给本群唯一专员处理。"
        : "若可直接拍板答复（不需调用专员）用 `mode: \"direct\"` 并填 `directReply`；若缺只有老板知道的内部拍板参数用 `mode: \"needs_info\"` 并填 `missingFields` + `directReply`；若涉及越权/敏感违规用 `mode: \"blocked\"` 并填 `directReply`。",
      "",
      `【老板原话】\n${params.bossBrief}`,
    ].join("\n");

    const planExec = await params.executeRole({
      role: pmRole,
      prompt: planPrompt,
      bossBrief: params.bossBrief,
    });

    if (planExec.directive.kind === "blocked") {
      return {
        plan: { mode: "blocked", reasoning: planExec.directive.instruction || "安全拦停", steps: [] },
        stepResults: [planExec],
        executedRoles: [],
        finalText: planExec.cleanText || "已按风险规则暂停处理。",
        finalStatus: "blocked",
        generatedImagePaths: [],
        generatedVideoPaths: [],
        sources: planExec.sources,
        toolTrace: ["pm:phase1_blocked"],
        durationMs: Date.now() - startedAt,
      };
    }

    let plan = parsePmPlan(planExec.cleanText || planExec.text, params.allowedMembers, {
      qaRequired: roster.qaRequired,
      maxSteps: 5,
    });

    // Hard guard: sensitive groups (`accounting` / `legal`) cannot skip their specialist via `direct`!
    if (
      roster.sensitiveIsolation &&
      plan.mode === "direct" &&
      params.allowedMembers.length === 1
    ) {
      const onlyRole = params.allowedMembers[0];
      plan = {
        mode: "delegate",
        reasoning: "敏感部门强制交由专员核查。",
        steps: [{ role: onlyRole, task: params.bossBrief, why: "敏感业务强制核查" }],
      };
    }

    const allSources = new Set<string>(planExec.sources);
    const allTrace: string[] = [`pm_plan:${plan.mode}:${plan.steps.map((s) => s.role).join(">") || "none"}`];
    if (planExec.toolTrace) allTrace.push(...planExec.toolTrace);

    if (plan.mode !== "delegate") {
      const safeReply =
        plan.directReply ||
        (plan.mode === "blocked" ? `已暂停处理：${plan.reasoning}` : plan.reasoning);
      return {
        plan,
        stepResults: [planExec],
        executedRoles: [],
        finalText: safeReply,
        finalStatus:
          plan.mode === "blocked" ? "blocked" : plan.mode === "needs_info" ? "revise" : "normal",
        generatedImagePaths: [],
        generatedVideoPaths: [],
        sources: Array.from(allSources),
        toolTrace: allTrace,
        durationMs: Date.now() - startedAt,
      };
    }

    // Phase 2: Execute validated specialist steps
    const stepResults: RoleExecutionResult[] = [];
    const executedRoles: RoleKey[] = [];
    // Keep only the LATEST media per producer role so rework replaces rejected drafts!
    const latestImageByRole = new Map<RoleKey, string>();
    const latestVideoByRole = new Map<RoleKey, string>();
    let transcript = "";
    let finalStatus: "pass" | "revise" | "blocked" | "normal" = "normal";
    let qaRetried = false;

    const queue: PmPlanStep[] = [...plan.steps];
    for (let i = 0; i < queue.length; i++) {
      if (params.signal?.aborted) {
        finalStatus = "blocked";
        allTrace.push("pm:aborted");
        break;
      }

      const step = queue[i];
      const specialist = params.roles[step.role];
      await params.onProgress?.(friendlyProgressForRole(step.role), i + 1, queue.length);

      const currentImages = Array.from(latestImageByRole.values());
      const stepRes = await params.executeRole({
        role: specialist,
        prompt: step.task,
        bossBrief: params.bossBrief,
        transcriptContext: transcript || undefined,
        generatedImagePaths: currentImages,
        isFinalQaRound: step.role === "qa-director" && qaRetried,
      });

      stepResults.push(stepRes);
      executedRoles.push(step.role);
      stepRes.sources.forEach((u) => allSources.add(u));
      if (stepRes.toolTrace) allTrace.push(...stepRes.toolTrace.map((t) => `${step.role}:${t}`));
      if (stepRes.generatedImagePath) latestImageByRole.set(step.role, stepRes.generatedImagePath);
      if (stepRes.generatedVideoPath) latestVideoByRole.set(step.role, stepRes.generatedVideoPath);

      // Any new creative output invalidates a previous QA pass!
      if (CREATIVE_ROLES.has(step.role) && finalStatus === "pass") {
        finalStatus = "normal";
      }

      const clipped =
        stepRes.cleanText.length > 6000
          ? `${stepRes.cleanText.slice(0, 6000)}\n…（长文已截断，完整内容见归档）`
          : stepRes.cleanText;
      transcript += `\n\n--- 第 ${i + 1} 步：${specialist.displayName}（${stepRes.modelUsed}）---\n${clipped}`;

      // Stop fail-closed on blocked verdict — return specialist's exact warning verbatim!
      if (stepRes.directive.kind === "blocked") {
        finalStatus = "blocked";
        allTrace.push(`pm_stop:blocked_by_${step.role}`);
        return {
          plan,
          stepResults,
          executedRoles,
          finalText: stepRes.cleanText,
          finalStatus: "blocked",
          // Never upload unapproved media on blocked verdict!
          generatedImagePaths: [],
          generatedVideoPaths: [],
          sources: Array.from(allSources),
          toolTrace: allTrace,
          durationMs: Date.now() - startedAt,
        };
      }

      // Single controlled QA rework loop when QA rejects a deliverable
      if (step.role === "qa-director" && stepRes.directive.kind === "revise") {
        const target = stepRes.directive.targetRole;
        if (!qaRetried && target && params.allowedMembers.includes(target) && queue.length + 2 <= 7) {
          qaRetried = true;
          allTrace.push(`pm_rework:${target}`);
          await params.onProgress?.("发现一处问题，正在修正并复核…", i + 1, queue.length + 2);
          queue.splice(
            i + 1,
            0,
            {
              role: target,
              task: `【返工修正】审查未通过：${stepRes.directive.instruction}\n请保留原本真实事实并彻底修复后交付新版。`,
              why: "按审查意见返工",
            },
            {
              role: "qa-director",
              task: "本轮为返工复审，请对照此前问题逐项确认是否全部修复；仍有硬伤输出 [[VERDICT:BLOCKED|原因]]，全部达标输出 [[VERDICT:PASS]]。",
              why: "返工复审把关",
            },
          );
          continue;
        }
        finalStatus = "revise";
        return {
          plan,
          stepResults,
          executedRoles,
          finalText: stepRes.cleanText,
          finalStatus: "revise",
          generatedImagePaths: [],
          generatedVideoPaths: [],
          sources: Array.from(allSources),
          toolTrace: allTrace,
          durationMs: Date.now() - startedAt,
        };
      }

      if (step.role === "qa-director" && stepRes.directive.kind === "pass") {
        finalStatus = "pass";
      }
    }

    // Hard final QA check before allowing media/pass delivery!
    const hasCreativeExecuted = executedRoles.some((r) => CREATIVE_ROLES.has(r));
    const lastExecuted = stepResults[stepResults.length - 1];
    const qaPassedAtEnd =
      lastExecuted?.roleKey === "qa-director" && lastExecuted.directive.kind === "pass";
    if (roster.qaRequired && hasCreativeExecuted && !qaPassedAtEnd) {
      finalStatus = "blocked";
      return {
        plan,
        stepResults,
        executedRoles,
        finalText: `⚠️ 成品尚未通过最终审核，已暂停标记为可发布。\n\n${lastExecuted?.cleanText ?? ""}`.trim(),
        finalStatus: "blocked",
        generatedImagePaths: [],
        generatedVideoPaths: [],
        sources: Array.from(allSources),
        toolTrace: [...allTrace, "pm:final_qa_gate_blocked"],
        durationMs: Date.now() - startedAt,
      };
    }

    const approvedImages = Array.from(latestImageByRole.values());
    const approvedVideos = Array.from(latestVideoByRole.values());

    // Fast path: single specialist step preserves exact numbers/clauses without extra LLM latency
    if (stepResults.length === 1) {
      return {
        plan,
        stepResults,
        executedRoles,
        finalText: stepResults[0].cleanText,
        finalStatus:
          stepResults[0].directive.kind === "revise" ? "revise" : finalStatus,
        generatedImagePaths: approvedImages,
        generatedVideoPaths: approvedVideos,
        sources: Array.from(allSources),
        toolTrace: allTrace,
        durationMs: Date.now() - startedAt,
      };
    }

    // Phase 3: Executive Synthesis by Group PM (`claude-opus-5-6`)
    await params.onProgress?.("结果已核对，正在整理交付…", executedRoles.length, executedRoles.length);

    const statusBadge =
      finalStatus === "pass"
        ? "✅ 已核对通过，可直接拍板"
        : "ℹ️ 已整理完成（如涉及重要决策请老板过目）";

    const synthPrompt = [
      rosterBlock,
      "",
      "【当前任务阶段：最终汇总交付】",
      `当前真实状态：${statusBadge}`,
      `实际执行环节：${executedRoles.map((k) => ROLE_REGISTRY[k].displayName).join(" → ")}`,
      "交付要求（默认简体中文，严禁 `|` 表格、`###` 标题、AI味套话与汇报内部调度过程）：",
      "1. 第一行直接亮核心结论或风险提醒（**不要说「群组总理已汇总」**，像唯一负责的干练幕僚长直接汇报）。",
      "2. 原样保留最终通过的成品正文、真实来源 URL、关键精确数字与合同原文，绝不自行篡改或新增事实。",
      approvedImages.length > 0
        ? `3. 本次已通过审核并随卡片附上 ${approvedImages.length} 张配图。`
        : "",
      "4. 只有确实需要老板继续操作时才补 1 行自然提示。",
      "",
      `【老板原话】\n${params.bossBrief}`,
      "",
      `【各环节实际产出】${transcript}`,
    ]
      .filter(Boolean)
      .join("\n");

    const synthRes = await params.executeRole({
      role: pmRole,
      prompt: synthPrompt,
      bossBrief: params.bossBrief,
    });
    synthRes.sources.forEach((u) => allSources.add(u));
    if (synthRes.toolTrace) allTrace.push(...synthRes.toolTrace.map((t) => `pm_synth:${t}`));

    return {
      plan,
      stepResults: [...stepResults, synthRes],
      executedRoles,
      finalText: synthRes.cleanText,
      finalStatus,
      generatedImagePaths: approvedImages,
      generatedVideoPaths: approvedVideos,
      sources: Array.from(allSources),
      toolTrace: allTrace,
      durationMs: Date.now() - startedAt,
    };
  }
}
