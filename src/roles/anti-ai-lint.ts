export interface AiSlopMatch {
  pattern: string;
  excerpt: string;
}

export interface AiSlopReport {
  score: number;
  matches: AiSlopMatch[];
  needsHumanize: boolean;
}

const SLOP_RULES: Array<{ name: string; regex: RegExp; weight: number }> = [
  // Chinese contrast/slogan templates
  { name: "不是…而是…對稱句", regex: /(?:這|这)?(?:並|并)?不是[^。！？\n]{1,22}[，,]\s*而是[^。！？\n]{1,26}/g, weight: 2 },
  { name: "真正…從來不是…", regex: /真正[^。！？\n]{0,14}(?:從來|从来)?不是/g, weight: 2 },
  { name: "交給AI…責任還是", regex: /可以交[給给]\s*AI[^。！？\n]{0,12}(?:責任|责任)(?:還是|还是)/gi, weight: 3 },
  { name: "在這個…時代", regex: /在(?:這個|这个)[^。！？\n]{0,12}時代|在(?:這個|这个)[^。！？\n]{0,12}时代/g, weight: 2 },
  { name: "當…最後誰來", regex: /[當当][^。！？\n]{2,20}[，,][^。！？\n]{2,25}(?:最後|最后)(?:誰|谁)[來来]/g, weight: 2 },
  { name: "說白了/歸根結底/值得注意的是", regex: /(說白了|说白了|歸根結底|归根结底|值得注意的是|綜上所述|综上所述|毋庸置疑|毋庸置疑|不可否認|不可否认|換言之|换言之|這意味著|这意味着)/g, weight: 1 },
  { name: "互聯網黑話", regex: /(賦能|赋能|閉環|闭环|抓手|底層邏輯|底层逻辑|顆粒度|颗粒度|降維打擊|降维打击|高維度|高维度|心智佔領|心智占领)/g, weight: 1 },
  { name: "值得深思/令人震驚", regex: /(值得(?:我們|我们)?深思|令人震驚|令人震惊|不言而喻|細思極恐|细思极恐)/g, weight: 2 },
  { name: "客服/AI禮貌腔", regex: /(很高興為您|很高兴为您|這是一個很好的問題|这是一个很好的问题|希望這對您有所幫助|希望对您有所帮助|如果您還有任何)/g, weight: 2 },
  // English AI-slop templates
  { name: "EN not just X it's Y", regex: /it['’]s not just [^.,\n]{1,30},\s*it['’]s/gi, weight: 2 },
  { name: "EN AI cliché", regex: /\b(in today['’]s fast-paced world|game-?changer|delve into|let that sink in|navigate the landscape)\b/gi, weight: 2 },
  { name: "EN triple slogan", regex: /\b(here['’]s the thing:|stop and think about)\b/gi, weight: 1 },
];

export function detectAiSlop(text: string): AiSlopReport {
  const matches: AiSlopMatch[] = [];
  let score = 0;

  for (const rule of SLOP_RULES) {
    const found = text.match(rule.regex);
    if (!found) continue;
    for (const excerpt of found.slice(0, 2)) {
      matches.push({ pattern: rule.name, excerpt: excerpt.slice(0, 40) });
      score += rule.weight;
    }
  }

  // Extra penalty for overly symmetrical short-sentence poster endings
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? "";
  if (/^[^，。]{2,10}[，,][^，。]{2,10}。$/.test(lastLine) && /(還是|还是|才是|就是|才是你的)/.test(lastLine)) {
    matches.push({ pattern: "海報式昇華金句收尾", excerpt: lastLine });
    score += 2;
  }

  return {
    score,
    matches,
    needsHumanize: score >= 2,
  };
}
