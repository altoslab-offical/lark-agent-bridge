import fs from "node:fs";
import path from "node:path";

export interface GeneratedImageResult {
  filePath: string;
  modelUsed: string;
  size: string;
  quality: string;
}

export interface ImageSpec {
  prompt: string;
  size: "1536x1024" | "1024x1024" | "1024x1536";
  quality: "high" | "medium" | "low";
  draft?: boolean;
  altText?: string;
}

/**
 * Generate a real PNG via OpenAI GPT Image 2.6 (`gpt-image-2.6-sunburst` default
 * for boss-ready quality, `gpt-image-2.6-flare` for fast drafts) and save under `data/generated`.
 */
export async function generateOpenAiImage(params: {
  apiKey: string;
  baseUrl?: string;
  spec: ImageSpec;
  outputDir: string;
  model?: string;
  draftModel?: string;
  signal?: AbortSignal;
}): Promise<GeneratedImageResult> {
  const modelUsed = params.spec.draft
    ? params.draftModel ?? "gpt-image-2.6-flare"
    : params.model ?? "gpt-image-2.6-sunburst";
  const baseUrl = (params.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");

  const res = await fetch(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: modelUsed,
      prompt: params.spec.prompt,
      size: params.spec.size,
      quality: params.spec.quality,
      output_format: "png",
      n: 1,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`圖片生成失敗 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = json.data?.[0];
  let buffer: Buffer;

  if (first?.b64_json) {
    buffer = Buffer.from(first.b64_json, "base64");
  } else if (first?.url) {
    const imgRes = await fetch(first.url, { signal: params.signal });
    if (!imgRes.ok) {
      throw new Error(`圖片下載失敗 (${imgRes.status})`);
    }
    buffer = Buffer.from(await imgRes.arrayBuffer());
  } else {
    throw new Error("OpenAI Images API 未回傳圖片內容。");
  }

  fs.mkdirSync(params.outputDir, { recursive: true });
  const fileName = `x-visual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
  const filePath = path.join(params.outputDir, fileName);
  fs.writeFileSync(filePath, buffer);

  return {
    filePath,
    modelUsed,
    size: params.spec.size,
    quality: params.spec.quality,
  };
}

/**
 * Parse a JSON block emitted by the visual director LLM into a safe ImageSpec.
 */
export function parseImageSpecJson(rawText: string, fallbackPrompt: string): ImageSpec {
  const jsonMatch = rawText.match(/```json\s*([\s\S]*?)```/i) ?? rawText.match(/(\{[\s\S]*"prompt"[\s\S]*\})/i);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as Partial<ImageSpec>;
      const size =
        parsed.size === "1024x1024" ||
        parsed.size === "1024x1536" ||
        parsed.size === "1536x1024"
          ? parsed.size
          : "1536x1024";
      const quality =
        parsed.quality === "low" ||
        parsed.quality === "medium" ||
        parsed.quality === "high"
          ? parsed.quality
          : "high";
      if (typeof parsed.prompt === "string" && parsed.prompt.trim().length > 10) {
        return {
          prompt: parsed.prompt.trim(),
          size,
          quality,
          draft: Boolean(parsed.draft),
          altText: typeof parsed.altText === "string" ? parsed.altText.trim() : undefined,
        };
      }
    } catch {
      // Fall through to safe default
    }
  }
  return {
    prompt: fallbackPrompt,
    size: "1536x1024",
    quality: "high",
  };
}
