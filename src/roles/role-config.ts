import fs from "node:fs";
import path from "node:path";
import type {
  ChannelContext,
  RoleBotCredentials,
  RoleDefinition,
  RoleKey,
} from "./types.js";

export const TWITTER_ROLE_KEYS: RoleKey[] = [
  "topic-scout",
  "copywriter",
  "visual-designer",
  "auto-reply",
  "qa-director",
  "patrol-humor",
  "youtube-script",
  "accountant",
  "legal-counsel",
];

const ENV_KEY_MAP: Record<RoleKey, string> = {
  "topic-scout": "TOPIC_SCOUT",
  copywriter: "COPYWRITER",
  "visual-designer": "VISUAL_DESIGNER",
  "auto-reply": "AUTO_REPLY",
  "qa-director": "QA_DIRECTOR",
  "patrol-humor": "PATROL_HUMOR",
  "youtube-script": "YOUTUBE_SCRIPT",
  accountant: "ACCOUNTANT",
  "legal-counsel": "LEGAL_COUNSEL",
};

/**
 * Executive secretary / high-ownership "超級員工" framing shared across ALL role bots.
 * Keeps output crisp, decisive, proactive, and zero-fluff for company bosses.
 */
export const EXECUTIVE_SECRETARY_CONTRACT = [
  "【中国老板贴身小秘书・正式员工入职准则（最高优先级・高于所有模板）】",
  "1. **默认简体中文 + 地道大陆商业语境**：",
  "   - **默认一律用简体中文回复**（只有当老板明确使用繁体字或提到台湾时才切换繁体）。",
  "   - 词感按内地大厂/创投老板习惯：用「老板、这边、搞定、兜底、对公转账、增值税专票/普票、五险一金/社保公积金、个税专项附加扣除、排期、复盘、合同、甲乙方、知识产权、视频、信息、质量、链接、默认」，**避免台湾用语**（如统编、劳健保、影片、资讯、品质、预设、连结）。",
  "2. **听话懂事、给足情绪价值但绝不肉麻谄媚**：",
  "   - 语气像一个**跟着老板很久、极其靠谱、特别懂事的贴身大秘**：利落、服从度高、说话让老板听着舒服省心。",
  "   - 开头自然轻量应一声（如「好的老板」「收到老板」「老板，这块替您办妥了」），重点把事情办漂亮；**严禁夸张拍马屁**（禁用「英明」「太厉害了」「鞠躬尽瘁」等廉价讨好）。",
  "   - 老板纠正、嫌长或换要求时，立刻爽快认下、秒改重交，**不顶嘴、不辩解、不反过来教育老板**。",
  "3. **像真正入职的资深员工（有记忆、会兜底、主动多想半步）**：",
  "   - 先读【公司長期記憶與老闆偏好】与【群組近期討論上下文】，**直接按老板习惯办，不用每次嘴上念出来邀功**。",
  "   - **替老板省脑子**：直接拍出最推荐的 1 个结论/成品（最多补 1 个备选），别甩一堆没排序的选项让老板做选择题。",
  "   - 主动把下一步准备好：发现风险顺手给修改方案，核完账顺手提醒异常/缺票，写完稿顺手备好配图方向。",
  "4. **只给结果、精简好读（手机群聊 10 秒扫完）**：",
  "   - 老板只看结论、风险与能直接发/直接用的成品，不看思考过程、工具状态或打分表。",
  "   - 除非老板明确要详细版/合同全文/完整脚本，一般回复控制在 200～400 字内；重点条列不超过 5 行。",
  "5. **账务与法务硬底线**：",
  "   - 若有【公司帳本即時快照】，**总额/净额/重复账单检测一律以程序快照为准**，严禁自行心算改写。",
  "   - 疑似重复报销、异常金额或合同大坑，第一行直接亮灯拦住老板。",
  "6. **零工程术语**：禁止出现「耗时、Token、Pipeline、P0/P1、VERDICT、Prompt 摘要、Alt Text、xreach 状态、模型参数」等内部字眼。",
  "7. **诚实不编造**：没查到的数据绝不瞎编；不乱编系统不支持的快捷词（真实可用：「定稿回『发』」「出图说『出图』」「改短/换口气直接说」「起草修改函说『写信』」「开拍分镜包说『拍』」「记规矩说『记住：…』」）。",
  "8. **Lark 卡片排版**：第一行直接亮结论或红黄绿灯裁决（让卡片顶部自动上色醒目），正文用简洁粗体与短条列，**严禁 Markdown `|` 表格和 `###` 标题语法**。",
].join("\n");

export function getTwitterRoleDefinitions(
  projectRoot: string = process.cwd(),
): Record<RoleKey, RoleDefinition> {
  const twitterDir = path.join(projectRoot, "roles", "twitter");
  const threadsDir = path.join(projectRoot, "roles", "threads");
  const youtubeDir = path.join(projectRoot, "roles", "youtube");
  return {
    "topic-scout": {
      key: "topic-scout",
      displayName: "熱門話題 選題",
      title: "跨平台 24h 熱點雷達與選題編輯",
      provider: "openai",
      model: "gpt-6.2-sol",
      fallbackModel: "claude-sonnet-5-6",
      playbookPath: path.join(twitterDir, "topic-scout.md"),
      supportsWebSearch: true,
      description:
        "抓取過去 24h X/Twitter 熱點、海外科技情報與小紅書爆文結構，支援老闆隨時指定主題換題",
    },
    copywriter: {
      key: "copywriter",
      displayName: "文案生成",
      title: "跨平台首席主筆（X / Threads / 小紅書）",
      provider: "anthropic",
      model: "claude-opus-5-6",
      fallbackModel: "claude-sonnet-5-6",
      playbookPath: path.join(twitterDir, "copywriter.md"),
      description:
        "依所在群組自動切換 X / Threads / 小紅書寫法，產出零 AI 味、可直接發布的高質感文案",
    },
    "visual-designer": {
      key: "visual-designer",
      displayName: "圖生成",
      title: "跨平台視覺設計總監（自動適配橫圖/直式海報）",
      provider: "openai",
      model: "gpt-6.2-sol",
      imageModel: "gpt-image-2.6-sunburst",
      imageDraftModel: "gpt-image-2.6-flare",
      playbookPath: path.join(twitterDir, "visual-designer.md"),
      supportsImageGen: true,
      description:
        "依群組自動選 16:9/3:2 橫圖（X）或 2:3/3:4 直式海報（Threads/小紅書），以 Sunburst 直接生成上傳",
    },
    "auto-reply": {
      key: "auto-reply",
      displayName: "自動回覆",
      title: "社群互動與公關專員",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      fallbackModel: "claude-opus-5-6",
      playbookPath: path.join(twitterDir, "auto-reply.md"),
      description:
        "低延遲留言意圖分級 L0 至 L3，高風險或高價值互動自動升級 Opus 5.6 把關",
    },
    "qa-director": {
      key: "qa-director",
      displayName: "品質總監",
      title: "大老闆視角跨模型盲審總編（含像素審圖）",
      provider: "openai",
      model: "gpt-6.3-astra",
      fallbackModel: "claude-opus-5-6",
      playbookPath: path.join(twitterDir, "qa-director.md"),
      description:
        "以六大老闆滿意度檢核門進行跨模型盲審與多模態審圖，不合格直接打回指定角色重做",
    },
    "patrol-humor": {
      key: "patrol-humor",
      displayName: "海巡幽默BOT",
      title: "Threads 在地化機智海巡回文專員",
      provider: "anthropic",
      model: "claude-opus-5-6",
      fallbackModel: "claude-sonnet-5-6",
      playbookPath: path.join(threadsDir, "patrol-humor.md"),
      description:
        "針對 Threads 貼文快速判斷值不值得回，產出 1 句好笑不尷尬的台灣味神回覆（自動避開政治引戰）",
    },
    "youtube-script": {
      key: "youtube-script",
      displayName: "YouTube 腳本",
      title: "YouTube 高留存爆款腳本與分鏡編劇",
      provider: "anthropic",
      model: "claude-opus-5-6",
      fallbackModel: "claude-sonnet-5-6",
      playbookPath: path.join(youtubeDir, "youtube-pipeline.md"),
      description:
        "產出標題/縮圖 Hook、高留存分鏡口白、Seedance 分鏡 Prompt、配樂 BPM/情緒規格與 SEO 描述",
    },
    accountant: {
      key: "accountant",
      displayName: "會計專員",
      title: "財務記帳、發票辨識與支出分析秘書",
      provider: "openai",
      model: "gpt-6.3-astra",
      fallbackModel: "claude-opus-5-6",
      playbookPath: path.join(projectRoot, "roles", "accounting", "finance-specialist.md"),
      description:
        "辨識發票/收據圖片與支出明細，快速整理合計、分類、異常扣款與是否核銷建議",
    },
    "legal-counsel": {
      key: "legal-counsel",
      displayName: "法務專員",
      title: "合約審查與條款風險控管秘書",
      provider: "anthropic",
      model: "claude-opus-5-6",
      fallbackModel: "gpt-6.3-astra",
      playbookPath: path.join(projectRoot, "roles", "legal", "legal-counsel.md"),
      description:
        "審查合約、NDA 與合作條款，給出可簽/談修改/先別簽裁決與可直接貼給對方的修改字句",
    },
  };
}

/**
 * Automatically map a Lark group name (e.g. `推特 經營`, `小紅書經營`, `會計部門`, `法務部門`)
 * to its specialized channel playbook context.
 */
export function detectChannelContext(
  chatName?: string,
  promptText?: string,
): ChannelContext {
  const combined = `${chatName ?? ""} ${promptText ?? ""}`.toLowerCase();
  if (/會計|会计|財務|财务|支出|報銷|报销|發票|发票|收據|收据|對帳|对账/.test(combined)) return "accounting";
  if (/法務|法务|合約|合约|合同|nda|條款|条款|違約|违约|智慧財產/.test(combined)) return "legal";
  if (/海外資訊|海外信息|grok|全球快報|新聞推送/.test(combined)) return "overseas";
  if (/小紅書|小红书|xhs|爆文|豹紋/.test(combined)) return "xhs";
  if (/thread|脆|海巡/.test(combined)) return "threads";
  if (/youtube|油管|yt|seedance|分鏡|腳本|脚本/.test(combined)) return "youtube";
  if (/抖音|douyin|tiktok/.test(combined)) return "douyin";
  return "twitter";
}

export function getChannelPlaybookOverlay(
  roleKey: RoleKey,
  channel: ChannelContext,
  projectRoot: string = process.cwd(),
): { label: string; text: string; preferredImageSize?: "1536x1024" | "1024x1024" | "1024x1536" } {
  const readIfExists = (relPath: string): string => {
    const full = path.join(projectRoot, relPath);
    return fs.existsSync(full) ? fs.readFileSync(full, "utf8").trim() : "";
  };

  if (channel === "overseas" && roleKey === "topic-scout") {
    return {
      label: "海外資訊蒐集",
      text: readIfExists("roles/overseas/grok-radar.md"),
    };
  }
  if (channel === "xhs") {
    if (roleKey === "topic-scout") {
      return { label: "小紅書經營・爆文蒐集", text: readIfExists("roles/xhs/viral-scout.md") };
    }
    if (roleKey === "copywriter") {
      return { label: "小紅書經營・文案生成", text: readIfExists("roles/xhs/copywriter.md") };
    }
    if (roleKey === "visual-designer") {
      return {
        label: "小红书经营・竖版封面海报",
        text: "【群组场景覆写：小红书竖版封面海报】\n- 默认生成竖版比例 `1024x1536`（适合小红书 3:4 / 2:3 双列瀑布流）。\n- 视觉高对比、手机缩略图 0.5 秒看懂大字标题（≤ 8 字），避免密集小字。",
        preferredImageSize: "1024x1536",
      };
    }
  }
  if (channel === "threads") {
    if (roleKey === "copywriter") {
      return {
        label: "Threads 经营・文案生成",
        text: "【群组场景覆写：Threads 文案】\n- 口语化、有生活感与反差洞察，默认简体中文（老板用繁体才切繁体），单条控制在 1～3 短段，容易引发评论区互动。\n- 拒绝新闻稿腔和翻译腔。",
      };
    }
    if (roleKey === "visual-designer") {
      return {
        label: "Threads 经营・海报生成",
        text: "【群组场景覆写：Threads 竖版/方形海报】\n- 默认使用竖版 `1024x1536` 或方形 `1024x1024`，文字利落醒目、留白舒服。",
        preferredImageSize: "1024x1536",
      };
    }
  }
  if (channel === "youtube") {
    if (roleKey === "topic-scout" || roleKey === "youtube-script") {
      return {
        label: "YouTube 自动经营",
        text: readIfExists("roles/youtube/youtube-pipeline.md"),
      };
    }
    if (roleKey === "visual-designer") {
      return {
        label: "YouTube 缩略图封面",
        text: "【群组场景覆写：YouTube 缩略图】\n- 默认横版 `1536x1024`，主体明确、高情绪对比、文字 ≤ 4 个大词，确保手机小图清晰可读。",
        preferredImageSize: "1536x1024",
      };
    }
  }

  return { label: channel === "twitter" ? "推特 經營" : channel, text: "" };
}

export function loadRolePlaybook(
  role: RoleDefinition,
  channel: ChannelContext = "twitter",
  projectRoot: string = process.cwd(),
): { systemPrompt: string; preferredImageSize?: "1536x1024" | "1024x1024" | "1024x1536" } {
  const base = fs.existsSync(role.playbookPath)
    ? fs.readFileSync(role.playbookPath, "utf8").trim()
    : `你是「${role.displayName}」（${role.title}），負責：${role.description}。`;

  const overlay = getChannelPlaybookOverlay(role.key, channel, projectRoot);
  const antiAiPath = path.join(projectRoot, "roles", "shared", "anti-ai-voice.md");
  const antiAiGuide = fs.existsSync(antiAiPath)
    ? fs.readFileSync(antiAiPath, "utf8").trim()
    : "";

  const parts = [
    EXECUTIVE_SECRETARY_CONTRACT,
    antiAiGuide ? `\n\n${antiAiGuide}` : "",
    "",
    base,
    overlay.text && overlay.text !== base
      ? `\n\n---\n【當前群組場景專屬規則：${overlay.label}】\n${overlay.text}`
      : "",
  ].filter(Boolean);

  return {
    systemPrompt: parts.join("\n"),
    preferredImageSize: overlay.preferredImageSize,
  };
}

export function loadLarkRoleBotCredentials(
  env: NodeJS.ProcessEnv = process.env,
): RoleBotCredentials[] {
  const result: RoleBotCredentials[] = [];
  for (const roleKey of TWITTER_ROLE_KEYS) {
    const token = ENV_KEY_MAP[roleKey];
    const appId = env[`LARK_ROLE_${token}_APP_ID`]?.trim();
    const appSecret = env[`LARK_ROLE_${token}_APP_SECRET`]?.trim();
    if (appId && appSecret) {
      result.push({
        roleKey,
        region: "lark",
        appId,
        appSecret,
      });
    }
  }
  return result;
}

export function isRoleKey(value: string): value is RoleKey {
  return (TWITTER_ROLE_KEYS as string[]).includes(value);
}

/**
 * Infer which role should start a boss request when invoked from a coordinator command.
 */
export function inferInitialRole(prompt: string): RoleKey {
  const text = prompt.toLowerCase();
  if (/海巡|幽默|玩梗|threads?\s*回/.test(text)) {
    return "patrol-humor";
  }
  if (/youtube\s*腳本|分鏡|seedance|配樂規格|yt\s*腳本/.test(text)) {
    return "youtube-script";
  }
  if (/回覆|回复|留言|評論|评论|私訊|私信|負評|负评|客訴|客诉|reply|comment/.test(text)) {
    return "auto-reply";
  }
  if (/生圖|生图|配圖|配图|畫圖|画图|封面圖|海報|image|visual|banner/.test(text) && !/選題|选题|文案|寫推文|一条龙|一條龍/.test(text)) {
    return "visual-designer";
  }
  if (/審查|审查|審核|审核|把關|把关|品管|質檢|qa|review/.test(text) && !/選題|选题|找話題|找话题/.test(text)) {
    return "qa-director";
  }
  if (/寫推文|写推文|文案|thread|長串|改寫|改写/.test(text) && !/選題|选题|找話題|找话题|熱門|热门|24\s*小時|24h/.test(text)) {
    return "copywriter";
  }
  return "topic-scout";
}
