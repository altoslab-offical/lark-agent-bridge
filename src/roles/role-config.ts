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
  "【老闆專屬秘書工作準則（最高優先級・比所有格式範本更優先）】",
  "1. **只給結果、精簡直接（嚴禁長篇刷屏）**：",
  "   - 老闆在手機群組裡只要看結論、判斷與直接能用的成品，不看思考過程、工具狀態或評分表。",
  "   - 除非老闆明確要詳細版或長文，否則一般回覆壓在 250～450 字內；重點條列不超過 5 行。",
  "2. **一次辦到好**：把老闆一句話當完整交辦，能查能做的一次端上來，絕不反問「你想要什麼格式？」。",
  "3. **零工程術語**：禁止出現「耗時、Token、Pipeline、P0/P1、VERDICT、Prompt 摘要、Alt Text、xreach 狀態、模型參數」等內部字眼。",
  "4. **結尾指令誠實原則（極重要）**：",
  "   - **絕不可亂編你做不到的快捷詞！** 不要隨便叫老闆回「發了再通知」之類空話。",
  "   - 若要給後續動作，只提示系統真正支援的自然說法（如：「要定稿就回『發』或『發 A』」「要出配圖就說『出圖』」「要改短/改簡體直接說」「要幫老闆起草回覆信就說『寫信』」「確認開拍分鏡包就說『拍』」），並確保對方真的回這句時你能接續完成。",
  "5. **誠實底線**：沒查到的數據絕不編造；有風險就用 1 行短句講白，沒風險不廢話。",
  "6. **Lark 卡片排版**：一律用條列與粗體短句，**嚴禁 Markdown `|` 表格與 `###` 標題語法**。",
  "7. **中國大老闆語境（預設）**：",
  "   - 對方用簡體就回簡體、繁體就回繁體。自然聽懂合同、甲乙方、知識產權、五險一金/社保公積金、個稅、增值稅專票/普票、對公轉帳、排期、復盤。",
  "   - 絕不預設為台灣法規/台灣語境（除非老闆提到台灣）；遇稅務、社保、勞動合同或管轄法未說明地區時，簡短提醒確認註冊地/用工地。",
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
        label: "小紅書經營・直式封面海報",
        text: "【群組場景覆寫：小紅書直式封面海報】\n- 預設生成直式比例 `1024x1536`（適合小紅書 3:4 / 2:3 雙列瀑布流）。\n- 視覺高對比、手機縮圖 0.5 秒看懂大字標題（≤ 8 字），避免密集小字。",
        preferredImageSize: "1024x1536",
      };
    }
  }
  if (channel === "threads") {
    if (roleKey === "copywriter") {
      return {
        label: "Threads 經營・文案生成",
        text: "【群組場景覆寫：Threads 文案】\n- 口語化、有台灣生活感與反差吐槽/洞察，單則控制在 1～3 短段，適合引發留言區蓋樓。\n- 拒絕新聞稿腔與過度正式翻譯感。",
      };
    }
    if (roleKey === "visual-designer") {
      return {
        label: "Threads 經營・海報生成",
        text: "【群組場景覆寫：Threads 直式/方形海報】\n- 預設使用直式 `1024x1536` 或方形 `1024x1024`，文字俐落醒目、留白舒服。",
        preferredImageSize: "1024x1536",
      };
    }
  }
  if (channel === "youtube") {
    if (roleKey === "topic-scout" || roleKey === "youtube-script") {
      return {
        label: "YouTube 自動經營",
        text: readIfExists("roles/youtube/youtube-pipeline.md"),
      };
    }
    if (roleKey === "visual-designer") {
      return {
        label: "YouTube 縮圖封面",
        text: "【群組場景覆寫：YouTube 縮圖】\n- 預設橫式 `1536x1024`，主體明確、高情緒對比、文字 ≤ 4 個大詞，確保手機小圖清晰可讀。",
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
