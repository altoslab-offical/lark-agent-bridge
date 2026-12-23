export type BossIntent =
  | { kind: "stop" }
  | { kind: "show_detail" }
  | { kind: "list_schedules" }
  | { kind: "cancel_schedule" }
  | { kind: "list_memory" }
  | { kind: "forget_memory"; keyword: string }
  | { kind: "clear_chat_memory" }
  | { kind: "view_ledger" }
  | { kind: "undo_ledger" }
  | { kind: "approve_latest" }
  | { kind: "schedule_request"; rawText: string }
  | { kind: "task"; text: string; autoPipeline: boolean };

/**
 * Pure natural-language intent detector designed for Mainland Chinese & Traditional Chinese
 * executives who never type `/` commands.
 */
export function detectBossIntent(rawText: string): BossIntent {
  const text = rawText.trim();
  const normalized = text.replace(/[！!。.,，？?~～]/g, "").trim();

  if (/^(停|停一下|暫停|暂停|停止|算了|不要了|先不用|先停|先別弄|先别弄|別跑了|别跑了|取消任務|取消任务|撤了|stop)$/i.test(normalized)) {
    return { kind: "stop" };
  }

  if (/^(看完整版|看明細|看明细|看細節|看细节|展開明細|展开明细|展開看看|展开看看|詳細報告|详细报告|審查明細|审查明细|看完整|完整過程|完整过程|看過程|看过程|看看全文|把詳情發來|把详情发来)$/.test(normalized)) {
    return { kind: "show_detail" };
  }

  if (/^(你記得哪些規則|你记得哪些规则|你記住什麼了|你记住什么了|你记住啥了|你記住啥了|有哪些規則|有哪些规则|記憶清單|记忆清单|查看記憶|查看记忆|看規則|看规则|規則清單|规则清单)$/.test(normalized)) {
    return { kind: "list_memory" };
  }

  if (/^(清空這個群記憶|清空这个群记忆|清空本群記憶|清空本群记忆|清空記憶|清空记忆|忘記所有規則|忘记所有规则)$/.test(normalized)) {
    return { kind: "clear_chat_memory" };
  }

  const forgetMatch = normalized.match(/^(?:忘記|忘记|刪掉規則|删掉规则|取消規則|取消规则)\s*[:：]?\s*(.+)$/);
  if (forgetMatch && forgetMatch[1].trim().length >= 2 && forgetMatch[1].trim().length <= 40) {
    return { kind: "forget_memory", keyword: forgetMatch[1].trim() };
  }

  if (/^(撤銷上一筆|撤销上一笔|刪掉上一筆|删掉上一笔|撤回上一筆|撤回上一笔|上一筆記錯了|上一笔记错了)$/.test(normalized)) {
    return { kind: "undo_ledger" };
  }

  if (/^(本月帳本|本月账本|查帳|查账|看帳本|看账本|帳本彙總|账本汇总|本月支出|本月收支|對帳|对账|看看這個月帳|看看这个月账)$/.test(normalized)) {
    return { kind: "view_ledger" };
  }

  if (/^(有哪些排程|查排程|看排程|排程清單|排程清单|有啥排期|排期表|看排期|查排期|什麼時候發|什么时候发|今天要發什麼|今天发啥|待發清單|待发清单)$/.test(normalized)) {
    return { kind: "list_schedules" };
  }

  if (/^(取消排程|取消排期|取消發文|取消发文|先別發|先别发|先別發了|先别发了|不要排程了|不發了|不发了|撤掉排期)$/.test(normalized)) {
    return { kind: "cancel_schedule" };
  }

  if (/^(發|发|就這版|就这版|這版可以|这版可以|這版行|这版行|ok|OK|可以發了|可以发了|核准|拍板|通過|通过|過了|过了|定稿|行|發吧|发吧|就這樣發|就这样发|就這麼發|就这么发)$/.test(normalized)) {
    return { kind: "approve_latest" };
  }

  // Natural language scheduling request (Mainland + Taiwan phrasing)
  if (
    /(明早|明天|後天|后天|今晚|今天|週[一二三四五六日天]|周[一二三四五六日天]|星期[一二三四五六日天]|下週|下周|\d{1,2}\s*月\s*\d{1,2}\s*[日號号]|\d{4}[-/]\d{1,2}[-/]\d{1,2})/.test(text) &&
    /(排程|排期|定時|定时|定點|定点|提醒我發|提醒我发|幫我發|帮我发|發佈|发布|發出來|发出来)/.test(text) &&
    text.length < 180
  ) {
    return { kind: "schedule_request", rawText: text };
  }

  // Infer full end-to-end delivery naturally even when boss doesn't say "一條龍"
  const explicitSingle = /^(只找|先找|只看|先看|先幫我查|先帮我查|先列出|只寫|只写|幫我改這句|帮我改这句|改短|改長|改长|換個角度|换个角度|只出圖|只出图|只畫|只画|回這則|回这则|回他|審查這篇|审查这篇|檢查這篇|检查这篇)/.test(text);
  const explicitPipeline = /一條龍|一条龙|整套|整一套|完整產出|完整产出|全套|自動交接|自动交接|做完交給|做完交给|直接往下|打包給我|打包给我|直接弄完|跑一遍|別整虛的|别整虚的/.test(text);
  const implicitPipeline =
    !explicitSingle &&
    /(做一篇|產一篇|产一篇|生一篇|弄一篇|搞一篇|整一篇|出一篇|發一篇|发一篇|準備一篇|准备一篇|來一篇|来一篇|做一則|做一条|來一則|来一条|整一条|做一集|規劃一集|规划一集).*(推文|推特|貼文|贴文|貼|筆記|笔记|小紅書|小红书|thread|脆|youtube|yt|影片|视频)/i.test(text);

  return {
    kind: "task",
    text,
    autoPipeline: explicitPipeline || implicitPipeline,
  };
}

/**
 * Summarize a role's full output into a crisp 1-2 line boss-friendly progress receipt
 * for intermediate pipeline hops (so group chat stays clean and scannable).
 */
export function buildCompactProgressReceipt(
  displayName: string,
  cleanText: string,
  nextMention?: string,
  nextActionLabel?: string,
): string {
  const headline = extractHeadline(cleanText);
  const body = `✅ ${displayName}：${headline}`;
  if (nextMention) {
    return `${body}\n→ 已交給 ${nextMention}${nextActionLabel ? ` ${nextActionLabel}` : ""}`;
  }
  return body;
}

function extractHeadline(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith("#") &&
        !l.startsWith("---") &&
        !l.startsWith("```") &&
        !l.startsWith("|"),
    );

  const preferred = lines.find(
    (l) =>
      /(Top\s*1|首推|主標|主标|結論|结论|標題|标题|主題|主题|建議用|建议用|選題|选题)/.test(l) &&
      l.length > 6,
  );
  const picked = (preferred ?? lines[0] ?? "已完成本階段工作")
    .replace(/^#+\s*/, "")
    .replace(/^\-\s*/, "")
    .replace(/\*\*/g, "")
    .trim();
  return picked.length > 90 ? `${picked.slice(0, 88)}…` : picked;
}

/**
 * Parse a natural-language Chinese time expression into a future ISO timestamp (UTC+8 default).
 * Respects custom Anthropic `baseUrl` and rejects past/tz-naive timestamps.
 */
export async function parseNaturalScheduleWithAi(params: {
  anthropicApiKey: string;
  baseUrl?: string;
  text: string;
  nowIso?: string;
}): Promise<{ publishAtIso: string; title: string; body: string } | null> {
  const nowMs = params.nowIso ? Date.parse(params.nowIso) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const baseUrl = (params.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": params.anthropicApiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      max_tokens: 300,
      system: [
        "你是时间解析助手，将老板的自然语言中文排期要求转成纯 JSON（不要任何多余说明文字）。",
        `当前 UTC 时间：${nowIso}（默认时区 Asia/Shanghai +08:00）。`,
        '输出格式：{"publishAtIso":"2026-12-24T09:00:00+08:00","title":"简短标题","body":"要发布的内容或备注"}',
        "必须包含明确时区偏移（如 +08:00 或 Z），且必须是未来时间；无法判断则输出 {\"publishAtIso\":null}。",
      ].join("\n"),
      messages: [{ role: "user", content: params.text }],
    }),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const raw = json.content?.find((c) => c.type === "text")?.text ?? "";
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[0]) as {
      publishAtIso?: string | null;
      title?: string;
      body?: string;
    };
    if (!parsed.publishAtIso) return null;
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(parsed.publishAtIso.trim())) return null;
    const targetMs = Date.parse(parsed.publishAtIso);
    if (!Number.isFinite(targetMs) || targetMs <= nowMs) return null;
    return {
      publishAtIso: new Date(targetMs).toISOString(),
      title: parsed.title?.trim() || "老板交办排期贴文",
      body: parsed.body?.trim() || params.text,
    };
  } catch {
    return null;
  }
}
