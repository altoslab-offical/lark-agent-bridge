import fs from "node:fs";
import path from "node:path";
import type * as lark from "@larksuiteoapi/node-sdk";
import type { DownloadedAttachment, IncomingAttachment, IncomingMessage } from "../types.js";

function sanitizeFileSegment(raw: string, fallback: string): string {
  const base = path.basename(raw || fallback);
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

export async function downloadAttachments(
  client: lark.Client,
  msg: IncomingMessage,
  attachments: IncomingAttachment[],
  dataDir: string,
  maxBytes: number,
): Promise<DownloadedAttachment[]> {
  if (attachments.length === 0) return [];

  const chatFolder = sanitizeFileSegment(
    `${msg.region}_${msg.chatId}`,
    msg.region,
  );
  const targetDir = path.join(dataDir, "attachments", chatFolder);
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  const results: DownloadedAttachment[] = [];

  for (const att of attachments) {
    const defaultName =
      att.type === "image" ? `${att.fileKey}.png` : `${att.fileKey}.bin`;
    const safeName = sanitizeFileSegment(
      att.fileName ?? defaultName,
      defaultName,
    );
    const safeMsgId = sanitizeFileSegment(msg.messageId, "msg");
    const destPath = path.join(targetDir, `${safeMsgId}_${safeName}`);

    try {
      const resp = await client.im.v1.messageResource.get({
        path: {
          message_id: msg.messageId,
          file_key: att.fileKey,
        },
        params: {
          type: att.type,
        },
      });

      const contentLengthHeader = resp.headers?.["content-length"];
      const contentLength = contentLengthHeader
        ? Number.parseInt(String(contentLengthHeader), 10)
        : 0;
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        results.push({
          type: att.type,
          fileKey: att.fileKey,
          originalName: att.fileName ?? safeName,
          error: `檔案過大（${Math.round(contentLength / 1024 / 1024)} MB，上限 ${Math.round(maxBytes / 1024 / 1024)} MB）`,
        });
        continue;
      }

      await resp.writeFile(destPath);
      const stat = fs.statSync(destPath);
      if (stat.size > maxBytes) {
        fs.rmSync(destPath, { force: true });
        results.push({
          type: att.type,
          fileKey: att.fileKey,
          originalName: att.fileName ?? safeName,
          error: `檔案下載後超過上限（${Math.round(stat.size / 1024 / 1024)} MB）`,
        });
        continue;
      }

      results.push({
        type: att.type,
        fileKey: att.fileKey,
        originalName: att.fileName ?? safeName,
        localPath: destPath,
      });
    } catch (err) {
      results.push({
        type: att.type,
        fileKey: att.fileKey,
        originalName: att.fileName ?? safeName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}
