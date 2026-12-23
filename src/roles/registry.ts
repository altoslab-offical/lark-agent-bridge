import type { RoleKey, RoleProvider } from "./types.js";

export type LarkHeaderColor =
  | "blue"
  | "wathet"
  | "turquoise"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "carmine"
  | "violet"
  | "purple"
  | "indigo"
  | "grey";

export type RiskLevel = "R0" | "R1" | "R2" | "R3";

export type RoleButtonAction =
  | "approve"
  | "shorten"
  | "image"
  | "detail"
  | "schedule_hint"
  | "draft_email"
  | "shoot_pack";

export interface RoleButtonPreset {
  action: RoleButtonAction;
  labelZhCn: string;
  labelZhTw: string;
  style?: "primary" | "default" | "danger";
  /** When true, automatically hidden on `blocked`, `revise`, `skip`, or `duplicate` verdicts. */
  hideWhenUnsafe?: boolean;
}

export interface RoleRegistryEntry {
  displayName: string;
  title: string;
  department: string;
  envToken: string;
  provider: RoleProvider;
  model: string;
  fallbackModel?: string;
  imageModel?: string;
  imageDraftModel?: string;
  reasoningEffort?: "low" | "medium" | "high";
  playbookRelPath: string;
  supportsWebSearch?: boolean;
  supportsImageGen?: boolean;
  /** Explicit flag controlling Anti-AI-Slop rewrite (never rewrite finance/legal/QA/visual outputs). */
  humanize: boolean;
  /** When true (default), auto-crawls URLs in prompt and runs live web search when needed. */
  autoWebBrowse?: boolean;
  riskLevel: RiskLevel;
  cardColor: LarkHeaderColor;
  isQa?: boolean;
  /** Optional allowlist of roles this role may hand off or order rework to. */
  allowedHandoffTargets?: RoleKey[];
  description: string;
  buttons: RoleButtonPreset[];
  approveReply: { zhCn: string; zhTw: string };
  approveToast: { zhCn: string; zhTw: string };
}

/**
 * Single Source of Truth for every AI employee role.
 * Adding a 10th/11th employee starts here (plus its `RoleKey` union entry in `types.ts`
 * and its trained `playbook.md` + `evals.jsonl` created via `npm run role:new`).
 */
export const ROLE_REGISTRY: Record<RoleKey, RoleRegistryEntry> = {
  "group-pm": {
    displayName: "群組總理",
    title: "群组总负责人（顶级产品经理 / 幕僚长）",
    department: "pm",
    envToken: "GROUP_PM",
    provider: "anthropic",
    model: "claude-opus-5-6",
    fallbackModel: "claude-sonnet-5-6",
    playbookRelPath: "roles/pm/group-pm.md",
    humanize: false,
    autoWebBrowse: true,
    riskLevel: "R1",
    cardColor: "violet",
    allowedHandoffTargets: [
      "topic-scout",
      "copywriter",
      "visual-designer",
      "auto-reply",
      "qa-director",
      "patrol-humor",
      "youtube-script",
      "accountant",
      "legal-counsel",
    ],
    description: "理解每个群组定位与可协作角色清单，把老板一句话拆解并调度群内专员一条龙闭环交付",
    buttons: [
      { action: "approve", labelZhCn: "定稿", labelZhTw: "定稿", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點" },
    ],
    approveReply: {
      zhCn: "好的老板，这版已拍板定稿！要定闹钟提醒发或接着推下一步，直接跟我说就行。",
      zhTw: "好的老闆，這版已拍板定稿！要定鬧鐘提醒發或接著推下一步，直接跟我說就行。",
    },
    approveToast: { zhCn: "已拍板定稿", zhTw: "已拍板定稿" },
  },
  "topic-scout": {
    displayName: "熱門話題 選題",
    title: "跨平台 24h 热点雷达与选题编辑",
    department: "growth",
    envToken: "TOPIC_SCOUT",
    provider: "openai",
    model: "gpt-6.2-sol",
    fallbackModel: "claude-sonnet-5-6",
    reasoningEffort: "medium",
    playbookRelPath: "roles/twitter/topic-scout.md",
    supportsWebSearch: true,
    humanize: true,
    riskLevel: "R0",
    cardColor: "turquoise",
    allowedHandoffTargets: ["copywriter", "youtube-script", "qa-director"],
    description: "抓取过去 24h X/Twitter 热点、海外科技情报与小红书爆文结构，支持老板随时指定主题换题",
    buttons: [],
    approveReply: {
      zhCn: "好的老板，这题记下了！要交给文案直接说「继续」。",
      zhTw: "好的老闆，這題記下了！要交給文案直接說「繼續」。",
    },
    approveToast: { zhCn: "已确认选题", zhTw: "已確認選題" },
  },
  copywriter: {
    displayName: "文案生成",
    title: "跨平台首席主笔（X / Threads / 小红书）",
    department: "content",
    envToken: "COPYWRITER",
    provider: "anthropic",
    model: "claude-opus-5-6",
    fallbackModel: "claude-sonnet-5-6",
    playbookRelPath: "roles/twitter/copywriter.md",
    humanize: true,
    riskLevel: "R0",
    cardColor: "indigo",
    allowedHandoffTargets: ["visual-designer", "qa-director"],
    description: "依所在群组自动切换 X / Threads / 小红书写风，产出零 AI 味、可直接发布的高质感文案",
    buttons: [
      { action: "approve", labelZhCn: "定稿", labelZhTw: "定稿", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點" },
      { action: "image", labelZhCn: "出配图", labelZhTw: "出配圖", hideWhenUnsafe: true },
    ],
    approveReply: {
      zhCn: "好的老板，这版定稿了！要定闹钟提醒发，直接跟我说「明早 9 点提醒我发」就行。",
      zhTw: "好的老闆，這版定稿了！要定鬧鐘提醒發，直接跟我說「明早 9 點提醒我發」就行。",
    },
    approveToast: { zhCn: "已定稿", zhTw: "已定稿" },
  },
  "visual-designer": {
    displayName: "圖生成",
    title: "跨平台视觉设计总监（自动适配横图/竖版海报）",
    department: "design",
    envToken: "VISUAL_DESIGNER",
    provider: "openai",
    model: "gpt-6.2-sol",
    imageModel: "gpt-image-2.6-sunburst",
    imageDraftModel: "gpt-image-2.6-flare",
    reasoningEffort: "low",
    playbookRelPath: "roles/twitter/visual-designer.md",
    supportsImageGen: true,
    humanize: false,
    riskLevel: "R0",
    cardColor: "purple",
    allowedHandoffTargets: ["qa-director"],
    description: "依群组自动选 16:9/3:2 横图（X）或 2:3/3:4 竖版海报（Threads/小红书），以 Sunburst 直接生成上传",
    buttons: [],
    approveReply: {
      zhCn: "好的老板，这张图定稿了！需要改尺寸或再出一版直接说。",
      zhTw: "好的老闆，這張圖定稿了！需要改尺寸或再出一版直接說。",
    },
    approveToast: { zhCn: "已定稿配图", zhTw: "已定稿配圖" },
  },
  "auto-reply": {
    displayName: "自動回覆",
    title: "社群互动与公关专员",
    department: "community",
    envToken: "AUTO_REPLY",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    fallbackModel: "claude-opus-5-6",
    playbookRelPath: "roles/twitter/auto-reply.md",
    humanize: true,
    riskLevel: "R1",
    cardColor: "wathet",
    allowedHandoffTargets: ["qa-director"],
    description: "低延迟留言意图分级 L0 至 L3，高风险或高价值互动自动升级 Opus 5.6 把关",
    buttons: [
      { action: "approve", labelZhCn: "定稿 A", labelZhTw: "定稿 A", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點", hideWhenUnsafe: true },
    ],
    approveReply: {
      zhCn: "好的老板，已选定这条回复！想改语气或换个角度随时说。",
      zhTw: "好的老闆，已選定這條回覆！想改語氣或換個角度隨時說。",
    },
    approveToast: { zhCn: "已选定回复", zhTw: "已選定回覆" },
  },
  "qa-director": {
    displayName: "品質總監",
    title: "老板视角跨模型盲审总编（含像素审图）",
    department: "qa",
    envToken: "QA_DIRECTOR",
    provider: "openai",
    model: "gpt-6.3-astra",
    fallbackModel: "claude-opus-5-6",
    reasoningEffort: "medium",
    playbookRelPath: "roles/twitter/qa-director.md",
    humanize: false,
    riskLevel: "R1",
    cardColor: "green",
    isQa: true,
    allowedHandoffTargets: ["topic-scout", "copywriter", "visual-designer", "auto-reply"],
    description: "以六大老板满意度检核门进行跨模型盲审与多模态审图，不合格直接打回指定角色重做",
    buttons: [
      { action: "approve", labelZhCn: "定稿", labelZhTw: "定稿", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點" },
    ],
    approveReply: {
      zhCn: "好的老板，这版定稿了！要定闹钟提醒发，直接跟我说「明早 9 点提醒我发」就行。",
      zhTw: "好的老闆，這版定稿了！要定鬧鐘提醒發，直接跟我說「明早 9 點提醒我發」就行。",
    },
    approveToast: { zhCn: "已定稿", zhTw: "已定稿" },
  },
  "patrol-humor": {
    displayName: "海巡幽默BOT",
    title: "高情商机智海巡神回复专员",
    department: "threads",
    envToken: "PATROL_HUMOR",
    provider: "anthropic",
    model: "claude-opus-5-6",
    fallbackModel: "claude-sonnet-5-6",
    playbookRelPath: "roles/threads/patrol-humor.md",
    humanize: true,
    riskLevel: "R1",
    cardColor: "orange",
    allowedHandoffTargets: ["qa-director"],
    description: "针对社群贴文快速判断值不值得回，产出 1 句好笑不尴尬的神回复（自动避开政治/争议红线）",
    buttons: [
      { action: "approve", labelZhCn: "定稿 A", labelZhTw: "定稿 A", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點", hideWhenUnsafe: true },
    ],
    approveReply: {
      zhCn: "好的老板，已选定这条！想改语气或换个梗随时说。",
      zhTw: "好的老闆，已選定這條！想改語氣或換個梗隨時說。",
    },
    approveToast: { zhCn: "已选定回复", zhTw: "已選定回覆" },
  },
  "youtube-script": {
    displayName: "YouTube 腳本",
    title: "YouTube 高留存爆款脚本与分镜编剧",
    department: "video",
    envToken: "YOUTUBE_SCRIPT",
    provider: "anthropic",
    model: "claude-opus-5-6",
    fallbackModel: "claude-sonnet-5-6",
    playbookRelPath: "roles/youtube/youtube-pipeline.md",
    humanize: true,
    riskLevel: "R0",
    cardColor: "carmine",
    allowedHandoffTargets: ["visual-designer", "qa-director"],
    description: "产出标题/缩略图 Hook、高留存分镜口白、Seedance 开拍资料包、配乐规格与 SEO 描述",
    buttons: [
      { action: "shoot_pack", labelZhCn: "定稿开拍包", labelZhTw: "定稿開拍包", style: "primary", hideWhenUnsafe: true },
      { action: "shorten", labelZhCn: "改短一点", labelZhTw: "改短一點" },
    ],
    approveReply: {
      zhCn: "好的老板，脚本定稿了！随时说「拍」我立刻出开拍资料包。",
      zhTw: "好的老闆，腳本定稿了！隨時說「拍」我立刻出開拍資料包。",
    },
    approveToast: { zhCn: "已定稿脚本", zhTw: "已定稿腳本" },
  },
  accountant: {
    displayName: "會計專員",
    title: "财务记账、发票辨识与支出分析管家",
    department: "accounting",
    envToken: "ACCOUNTANT",
    provider: "openai",
    model: "gpt-6.3-astra",
    fallbackModel: "claude-opus-5-6",
    reasoningEffort: "medium",
    playbookRelPath: "roles/accounting/finance-specialist.md",
    humanize: false,
    riskLevel: "R2",
    cardColor: "blue",
    allowedHandoffTargets: [],
    description: "辨识发票/收据图片与支出明细，结合确定性账本精准合计、拦截重复报销",
    buttons: [
      { action: "approve", labelZhCn: "确认已核", labelZhTw: "確認已核", style: "primary", hideWhenUnsafe: true },
    ],
    approveReply: {
      zhCn: "好的老板，这笔账已确认记妥！补凭证或有新收支直接丢群里就行。",
      zhTw: "好的老闆，這筆帳已確認記妥！補憑證或有新收支直接丟群裡就行。",
    },
    approveToast: { zhCn: "已核对确认", zhTw: "已核對確認" },
  },
  "legal-counsel": {
    displayName: "法務專員",
    title: "合同审查与条款风险控管特助",
    department: "legal",
    envToken: "LEGAL_COUNSEL",
    provider: "anthropic",
    model: "claude-opus-5-6",
    fallbackModel: "gpt-6.3-astra",
    playbookRelPath: "roles/legal/legal-counsel.md",
    humanize: false,
    riskLevel: "R2",
    cardColor: "red",
    allowedHandoffTargets: [],
    description: "审查合同、NDA 与合作条款，给出红黄绿灯裁决与可直接贴给对方的修改字句",
    buttons: [
      { action: "draft_email", labelZhCn: "起草修改信", labelZhTw: "起草修改信", style: "primary" },
      { action: "shorten", labelZhCn: "改简短点", labelZhTw: "改簡短點" },
    ],
    approveReply: {
      zhCn: "好的老板，这版条款已确认！有新合同或对方回复随时发我。",
      zhTw: "好的老闆，這版條款已確認！有新合同或對方回覆隨時發我。",
    },
    approveToast: { zhCn: "已确认条款", zhTw: "已確認條款" },
  },
};

export const ROLE_KEYS = Object.keys(ROLE_REGISTRY) as RoleKey[];

export function getRoleMeta(roleKey: RoleKey): RoleRegistryEntry {
  return ROLE_REGISTRY[roleKey];
}

export function isRoleHumanizeEnabled(roleKey: RoleKey): boolean {
  return ROLE_REGISTRY[roleKey]?.humanize ?? false;
}

export function isRoleAutoWebBrowseEnabled(roleKey: RoleKey): boolean {
  return ROLE_REGISTRY[roleKey]?.autoWebBrowse ?? true;
}

export function getRoleCardColor(roleKey: RoleKey): LarkHeaderColor {
  return ROLE_REGISTRY[roleKey]?.cardColor ?? "blue";
}

export function getRoleReasoningEffort(
  roleKey: RoleKey,
): "low" | "medium" | "high" | undefined {
  return ROLE_REGISTRY[roleKey]?.reasoningEffort;
}

export function canRoleHandoffTo(fromRole: RoleKey, toRole: RoleKey): boolean {
  const allowed = ROLE_REGISTRY[fromRole]?.allowedHandoffTargets;
  if (!allowed) return true;
  return allowed.includes(toRole);
}
