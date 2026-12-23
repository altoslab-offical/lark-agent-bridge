export interface AiSlopMatch {
  pattern: string;
  excerpt: string;
  hardBan?: boolean;
}

export interface AiSlopReport {
  score: number;
  matches: AiSlopMatch[];
  needsHumanize: boolean;
}

const SLOP_RULES: Array<{ name: string; regex: RegExp; weight: number; hardBan?: boolean }> = [
  // Chinese contrast/slogan templates (with or without comma)
  { name: "不是…而是…对称句", regex: /(?:這|这)?(?:並|并)?不是[^。！？\n]{1,22}[，,]?\s*而是[^。！？\n]{1,26}/g, weight: 2, hardBan: true },
  { name: "真正…从来不是…", regex: /真正[^。！？\n]{0,14}(?:從來|从来)?不是/g, weight: 2, hardBan: true },
  { name: "交给AI…责任还是", regex: /可以交[給给]\s*AI[^。！？\n]{0,12}(?:責任|责任)(?:還是|还是)/gi, weight: 3, hardBan: true },
  { name: "在这个…时代", regex: /在(?:這個|这个)[^。！？\n]{0,12}(?:時代|时代)/g, weight: 2, hardBan: true },
  { name: "当…最后谁来", regex: /[當当][^。！？\n]{2,20}[，,][^。！？\n]{2,25}(?:最後|最后)(?:誰|谁)[來来]/g, weight: 2, hardBan: true },
  { name: "说白了/归根结底/公文腔", regex: /(說白了|说白了|歸根結底|归根结底|值得注意的是|綜上所述|综上所述|毋庸置疑|不可否認|不可否认|換言之|换言之|這意味著|这意味着)/g, weight: 2, hardBan: true },
  { name: "互联网黑话", regex: /(賦能|赋能|閉環|闭环|抓手|底層邏輯|底层逻辑|顆粒度|颗粒度|降維打擊|降维打击|高維度|高维度|心智佔領|心智占领)/g, weight: 2, hardBan: true },
  { name: "油腻/老梗套话", regex: /(笑死我了|太真實了|太真实了|值得(?:我們|我们)?深思|令人震驚|令人震惊|不言而喻|細思極恐|细思极恐)/g, weight: 2, hardBan: true },
  { name: "客服/AI礼貌腔", regex: /(很高興為您|很高兴为您|這是一個很好的問題|这是一个很好的问题|希望這對您有所幫助|希望对您有所帮助|如果您還有任何|如果您还有任何)/g, weight: 2, hardBan: true },
  // English AI-slop templates
  { name: "EN not just X it's Y", regex: /it['’]s not just [^.,\n]{1,30},\s*it['’]s/gi, weight: 2, hardBan: true },
  { name: "EN AI cliché", regex: /\b(in today['’]s fast-paced world|game-?changer|delve into|let that sink in|navigate the landscape)\b/gi, weight: 2, hardBan: true },
  { name: "EN triple slogan", regex: /\b(here['’]s the thing:|stop and think about)\b/gi, weight: 1 },
];

export function detectAiSlop(
  text: string,
  options?: { ignoreQuoted?: boolean },
): AiSlopReport {
  const scanned = options?.ignoreQuoted
    ? text.replace(/[「“"][^」”"\n]{1,60}[」”"]/g, " ")
    : text;
  const matches: AiSlopMatch[] = [];
  let score = 0;
  let hasHardBan = false;

  for (const rule of SLOP_RULES) {
    const found = scanned.match(rule.regex);
    if (!found) continue;
    for (const excerpt of found.slice(0, 2)) {
      matches.push({ pattern: rule.name, excerpt: excerpt.slice(0, 40), hardBan: rule.hardBan });
      score += rule.weight;
      if (rule.hardBan) hasHardBan = true;
    }
  }

  // Extra penalty for overly symmetrical short-sentence poster endings
  const lines = scanned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? "";
  if (/^[^，。]{2,10}[，,][^，。]{2,10}。$/.test(lastLine) && /(還是|还是|才是|就是|才是你的)/.test(lastLine)) {
    matches.push({ pattern: "海报式升华金句收尾", excerpt: lastLine, hardBan: true });
    score += 2;
    hasHardBan = true;
  }

  return {
    score,
    matches,
    needsHumanize: hasHardBan || score >= 2,
  };
}

const BUCK_PASSING_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "推回老板自己查", regex: /(请老板自己|麻烦老板自己|您可以自己去|你可以自己去|建议您自己去|建议你自己去|麻烦您去搜|请您自行去|请你自行去|老板可以打开官网|您可以打开官网|麻烦您帮我搜|请您帮我查|请你帮我查)/g },
  { name: "谎称无法联网/开网页", regex: /(我无法联网|我不能联网|我没有联网|我无法打开网页|我打不开网页|我不能访问链接|我无法访问网页|无法直接访问该链接|不支持访问网页)/g },
  { name: "把整理工作反推老板", regex: /(您先去整理|请您先整理好|麻烦您复制粘贴给我看|您把网页内容贴给我)/g },
];

/**
 * Detects lazy buck-passing phrases where an AI employee tries to push work
 * (searching, opening public URLs, verifying facts) back onto the boss.
 */
export function detectBossBuckPassing(text: string): {
  violates: boolean;
  matches: Array<{ pattern: string; excerpt: string }>;
} {
  const matches: Array<{ pattern: string; excerpt: string }> = [];
  for (const rule of BUCK_PASSING_PATTERNS) {
    const found = text.match(rule.regex);
    if (!found) continue;
    for (const excerpt of found.slice(0, 2)) {
      matches.push({ pattern: rule.name, excerpt });
    }
  }
  return { violates: matches.length > 0, matches };
}
