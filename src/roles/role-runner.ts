import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { detectAiSlop } from "./anti-ai-lint.js";
import { parseDirective } from "./handoff-bus.js";
import { loadRolePlaybook } from "./role-config.js";
import { generateOpenAiImage, parseImageSpecJson } from "./tools/image-gen.js";
import { extractUniqueUrls, fetchLiveTwitterTopics } from "./tools/x-trends.js";
import type {
  RoleDefinition,
  RoleExecutionInput,
  RoleExecutionResult,
} from "./types.js";

const ANTHROPIC_VERSION = "2023-06-01";

async function callAnthropicText(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const baseUrl = (params.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": params.apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: params.maxTokens ?? 2048,
      // Prompt caching on static role playbooks slashes repeated input token costs up to 90%.
      system: [
        {
          type: "text",
          text: params.systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [{ role: "user", content: params.userPrompt }],
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API 失敗 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  return (
    json.content
      ?.filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n")
      .trim() || "(無輸出)"
  );
}

async function callOpenAiText(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  imagePaths?: string[];
  reasoningEffort?: "low" | "medium" | "high";
  signal?: AbortSignal;
}): Promise<string> {
  const baseUrl = (params.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const validImages = (params.imagePaths ?? []).filter((p) => fs.existsSync(p));
  const inputPayload =
    validImages.length > 0
      ? [
          {
            role: "user",
            content: [
              { type: "input_text", text: params.userPrompt },
              ...validImages.map((imgPath) => ({
                type: "input_image",
                image_url: `data:image/png;base64,${fs.readFileSync(imgPath).toString("base64")}`,
              })),
            ],
          },
        ]
      : params.userPrompt;

  const body: Record<string, unknown> = {
    model: params.model,
    instructions: params.systemPrompt,
    input: inputPayload,
  };
  if (params.reasoningEffort) {
    body.reasoning = { effort: params.reasoningEffort };
  }

  const res = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API 失敗 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    output?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  const texts: string[] = [];
  for (const item of json.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text" && c.text) texts.push(c.text);
    }
  }
  return texts.join("\n").trim() || "(無輸出)";
}

/**
 * Automatic 1-pass Anti-AI-Slop humanizer rewrite triggered only when
 * `detectAiSlop()` catches concrete robotic clichés (`score >= 2`).
 */
async function humanizeDraftIfNeeded(params: {
  config: AppConfig;
  text: string;
  roleKey: string;
  signal?: AbortSignal;
}): Promise<string> {
  if (!params.config.claude.apiKey) return params.text;
  if (params.roleKey === "visual-designer") return params.text;

  const report = detectAiSlop(params.text);
  if (!report.needsHumanize) return params.text;

  const hitSummary = report.matches
    .slice(0, 6)
    .map((m) => `「${m.excerpt}」(${m.pattern})`)
    .join("、");

  try {
    const rewritten = await callAnthropicText({
      apiKey: params.config.claude.apiKey,
      baseUrl: params.config.claude.baseUrl,
      model: "claude-sonnet-5-6",
      systemPrompt: [
        "你是大廠總裁辦的首席文字編輯，專門把「AI 味很重的草稿」改成「像資深真人總監在群裡發消息」。",
        "硬規則：",
        "1. 保留所有真實事實、數字、連結、金額、法律修改字句與原本結構重點，**絕不新增未出現的事實**。",
        "2. 徹底刪改掉以下被抓包的 AI 句型與黑話：",
        "   - 「不是…而是…」「真正…從來不是…」「可以交給 AI，責任還是…」「當…最後誰來…」對稱警句",
        "   - 「在這個時代」「說白了」「歸根結底」「值得注意的是」「綜上所述」「賦能」「閉環」「抓手」「底層邏輯」",
        "   - 海報式昇華金句結尾（說完事情與建議就停！）",
        "3. 長短句自然交錯，像真人在跟中國大老闆匯報。保持簡潔，不加解釋前言，直接輸出改寫後正文。",
      ].join("\n"),
      userPrompt: `【系統偵測到的 AI 味位置】${hitSummary}\n\n【請改寫這段草稿】\n${params.text}`,
      maxTokens: 2500,
      signal: params.signal,
    });
    return rewritten && rewritten !== "(無輸出)" ? rewritten : params.text;
  } catch {
    return params.text;
  }
}

export class RoleRunner {
  constructor(private readonly config: AppConfig) {}

  async execute(input: RoleExecutionInput): Promise<RoleExecutionResult> {
    const startedAt = Date.now();
    const { role } = input;
    const channelContext = input.channelContext ?? "twitter";
    const { systemPrompt: playbook, preferredImageSize } = loadRolePlaybook(
      role,
      channelContext,
    );

    const contextHeader = [
      input.chatName ? `【當前所在群組】${input.chatName}（場景：${channelContext}）` : "",
      input.chatHistory
        ? `【群組近期討論上下文（請務必承接，不要答非所問）】\n${input.chatHistory}`
        : "",
      input.transcriptContext
        ? `\n【前幾棒夥伴已完成的交付】\n${input.transcriptContext}`
        : "",
      input.isFinalQaRound
        ? "\n【系統提醒】本輪已是最後一輪複審，請勿再打回重做；直接給老闆最終建議並輸出 `[[VERDICT:PASS]]`。"
        : "",
      `\n【老闆原始需求】\n${input.bossBrief}`,
      `\n【本次交辦給「${role.displayName}」的任務】\n${input.prompt}`,
    ]
      .filter(Boolean)
      .join("\n");

    let rawText = "";
    let modelUsed = role.model;
    let sources: string[] = [];
    let generatedImagePath: string | undefined;
    let generatedImageAlt: string | undefined;
    let dataSourceLabel: string | undefined;
    let escalated = false;

    if (role.key === "topic-scout" && role.supportsWebSearch) {
      const xaiApiKey = process.env.XAI_API_KEY?.trim() || undefined;
      if (!xaiApiKey && !this.config.codex.apiKey) {
        throw new Error("`熱門話題 選題` 需要 XAI_API_KEY 或 OPENAI_API_KEY。");
      }
      const res = await fetchLiveTwitterTopics({
        xaiApiKey,
        grokModel: process.env.GROK_MODEL?.trim() || "grok-4.7",
        openAiApiKey: this.config.codex.apiKey,
        openAiBaseUrl: this.config.codex.baseUrl,
        model: role.model,
        systemPrompt: playbook,
        userPrompt: contextHeader,
        signal: input.signal,
      });
      rawText = res.text;
      sources = res.sources;
      dataSourceLabel = res.dataSourceLabel;
      if (res.dataSourceLabel.includes("Grok")) {
        modelUsed = process.env.GROK_MODEL?.trim() || "grok-4.7";
      }
    } else if (role.key === "visual-designer" && role.supportsImageGen) {
      if (!this.config.codex.apiKey) {
        throw new Error("`圖生成` 需要 OPENAI_API_KEY 以調用 GPT Image 2.6 Sunburst。");
      }
      const isDraft = /草稿|快圖|快一點|多試幾張|draft/i.test(
        `${input.bossBrief} ${input.prompt}`,
      );
      const defaultSize = preferredImageSize ?? "1536x1024";
      const artDirectorSystem = [
        playbook,
        "",
        "【工具格式要求】請在回覆最開頭先輸出一個 ```json 區塊給系統實際調用生圖 API：",
        "```json",
        `{ "prompt": "<refined English image prompt, minimal crisp text, editorial/tech executive aesthetic>", "size": "${defaultSize}", "quality": "high", "draft": false, "altText": "<一句無障礙說明>" }`,
        "```",
        "接著再輸出簡短的 2 行視覺說明與最後一行交接指令（若有需要）。",
      ].join("\n");

      rawText = await callOpenAiText({
        apiKey: this.config.codex.apiKey,
        baseUrl: this.config.codex.baseUrl,
        model: role.model,
        systemPrompt: artDirectorSystem,
        userPrompt: contextHeader,
        reasoningEffort: "medium",
        signal: input.signal,
      });

      const spec = parseImageSpecJson(
        rawText,
        `Editorial minimalist executive tech illustration for social post: ${input.prompt.slice(0, 200)}. Clean typography, high contrast, generous whitespace.`,
      );
      if (!rawText.includes('"size"') && preferredImageSize) {
        spec.size = preferredImageSize;
      }
      if (isDraft) {
        spec.draft = true;
        spec.quality = "medium";
      }

      const img = await generateOpenAiImage({
        apiKey: this.config.codex.apiKey,
        baseUrl: this.config.codex.baseUrl,
        spec,
        model: role.imageModel,
        draftModel: role.imageDraftModel,
        outputDir: path.join(this.config.dataDir, "generated"),
        signal: input.signal,
      });
      generatedImagePath = img.filePath;
      generatedImageAlt = spec.altText;
      modelUsed = `${role.model} + ${img.modelUsed}`;
      rawText = rawText.replace(/```json[\s\S]*?```/i, "").trim();
    } else if (role.provider === "anthropic") {
      if (!this.config.claude.apiKey) {
        throw new Error(`\`${role.displayName}\` 需要 ANTHROPIC_API_KEY。`);
      }
      rawText = await callAnthropicText({
        apiKey: this.config.claude.apiKey,
        baseUrl: this.config.claude.baseUrl,
        model: role.model,
        systemPrompt: playbook,
        userPrompt: contextHeader,
        maxTokens: role.key === "auto-reply" ? 900 : 3500,
        signal: input.signal,
      });

      if (
        role.key === "auto-reply" &&
        role.fallbackModel &&
        /L3|🚨|高風險|高风险|升級審核|升级审核/i.test(rawText)
      ) {
        escalated = true;
        modelUsed = `${role.model} → ${role.fallbackModel} (自動升級)`;
        rawText = await callAnthropicText({
          apiKey: this.config.claude.apiKey,
          baseUrl: this.config.claude.baseUrl,
          model: role.fallbackModel,
          systemPrompt: `${playbook}\n\n【升級覆核】偵測到高風險/高價值互動，請以資深公關主管身分重新把關，給出最穩健、零踩雷的回覆建議。`,
          userPrompt: `${contextHeader}\n\n【前線初判】\n${rawText}`,
          maxTokens: 1200,
          signal: input.signal,
        });
      }
    } else {
      if (!this.config.codex.apiKey) {
        throw new Error(`\`${role.displayName}\` 需要 OPENAI_API_KEY。`);
      }
      const generatedImgs =
        role.key === "qa-director" && input.transcriptContext
          ? Array.from(
              input.transcriptContext.matchAll(/\[已生成圖片檔案：([^\]]+)\]/g),
            ).map((m) => m[1].trim())
          : [];
      const attachmentImgs = Array.from(
        input.prompt.matchAll(/\[附件檔案路徑：([^\]]+)\]/g),
      )
        .flatMap((m) => m[1].split(","))
        .map((p) => p.trim())
        .filter((p) => /\.(png|jpe?g|webp|gif)$/i.test(p));
      const imagePaths = Array.from(new Set([...generatedImgs, ...attachmentImgs]));

      rawText = await callOpenAiText({
        apiKey: this.config.codex.apiKey,
        baseUrl: this.config.codex.baseUrl,
        model: role.model,
        systemPrompt: playbook,
        userPrompt: contextHeader,
        imagePaths,
        // Per OpenAI 2026 guidance, medium reasoning effort hits peak cost/quality balance on GPT-6.3 Astra.
        reasoningEffort: "medium",
        signal: input.signal,
      });
    }

    const parsed = parseDirective(rawText);
    const humanizedClean = await humanizeDraftIfNeeded({
      config: this.config,
      text: parsed.cleanText,
      roleKey: role.key,
      signal: input.signal,
    });

    if (sources.length === 0) {
      sources = extractUniqueUrls(humanizedClean);
    }

    return {
      roleKey: role.key,
      modelUsed,
      text: rawText,
      cleanText: humanizedClean,
      directive: parsed.directive,
      sources,
      generatedImagePath,
      generatedImageAlt,
      dataSourceLabel,
      escalated,
      durationMs: Date.now() - startedAt,
    };
  }
}

export function formatRoleCardHeader(role: RoleDefinition, modelUsed: string): string {
  return `${role.displayName}｜${modelUsed}`;
}
