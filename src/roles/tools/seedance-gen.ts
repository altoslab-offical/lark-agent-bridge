import fs from "node:fs";
import path from "node:path";

export interface SeedanceVideoResult {
  taskId: string;
  filePath: string;
  videoUrl: string;
  modelUsed: string;
}

export interface SeedanceTaskParams {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  prompt: string;
  ratio?: "16:9" | "9:16" | "1:1" | "adaptive";
  duration?: number;
  resolution?: "480p" | "720p" | "1080p";
  generateAudio?: boolean;
  outputDir: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  signal?: AbortSignal;
}

/**
 * Generates an MP4 clip via BytePlus ModelArk Seedance 2.6
 * (`POST /api/v3/contents/generations/tasks` + polling until succeeded).
 */
export async function generateSeedanceVideo(
  params: SeedanceTaskParams,
): Promise<SeedanceVideoResult> {
  const baseUrl = (
    params.baseUrl || "https://ark.ap-southeast.bytepluses.com/api/v3"
  ).replace(/\/+$/, "");
  const model = params.model || "dreamina-seedance-2-6-261215";

  const createRes = await fetch(`${baseUrl}/contents/generations/tasks`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      content: [{ type: "text", text: params.prompt }],
      ratio: params.ratio ?? "16:9",
      duration: params.duration ?? 5,
      resolution: params.resolution ?? "720p",
      generate_audio: params.generateAudio ?? true,
      watermark: false,
    }),
    signal: params.signal,
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Seedance 建立任務失敗 (${createRes.status}): ${errText.slice(0, 300)}`);
  }

  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new Error("Seedance API 未回傳任務 id。");
  }

  const taskId = created.id;
  const pollIntervalMs = params.pollIntervalMs ?? 5000;
  const deadline = Date.now() + (params.maxWaitMs ?? 180_000);

  while (Date.now() < deadline) {
    if (params.signal?.aborted) {
      throw new Error("Seedance 影片生成已中止。");
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));

    const pollRes = await fetch(`${baseUrl}/contents/generations/tasks/${taskId}`, {
      headers: { Authorization: `Bearer ${params.apiKey}` },
      signal: params.signal,
    });
    if (!pollRes.ok) continue;

    const statusJson = (await pollRes.json()) as {
      status?: string;
      content?: { video_url?: string };
      error?: { message?: string };
    };

    if (statusJson.status === "succeeded" && statusJson.content?.video_url) {
      const videoUrl = statusJson.content.video_url;
      const vidRes = await fetch(videoUrl, { signal: params.signal });
      if (!vidRes.ok) {
        throw new Error(`Seedance 下載影片失敗 (${vidRes.status})`);
      }
      const buffer = Buffer.from(await vidRes.arrayBuffer());
      fs.mkdirSync(params.outputDir, { recursive: true });
      const filePath = path.join(params.outputDir, `seedance-${Date.now()}-${taskId.slice(-6)}.mp4`);
      fs.writeFileSync(filePath, buffer);
      return { taskId, filePath, videoUrl, modelUsed: model };
    }

    if (statusJson.status === "failed" || statusJson.status === "cancelled") {
      throw new Error(
        `Seedance 任務失敗 (${statusJson.status}): ${statusJson.error?.message ?? "未知錯誤"}`,
      );
    }
  }

  throw new Error(`Seedance 任務 ${taskId} 輪詢逾時，請稍後查詢。`);
}
