import fs from "node:fs";
import path from "node:path";
import { expandHomePath, type AppConfig } from "./config.js";

export interface AccessCheckResult {
  allowed: boolean;
  reason?: string;
}

export function checkUserAccess(
  openId: string,
  commandName: string | null,
  cfg: Pick<AppConfig, "allowOpenIds" | "allowAllUsers">,
): AccessCheckResult {
  // Always allow /whoami so first-time Mac mini setup can discover the user's open_id.
  if (commandName === "whoami") {
    return { allowed: true };
  }

  if (cfg.allowAllUsers) {
    return { allowed: true };
  }

  if (cfg.allowOpenIds.size === 0) {
    return {
      allowed: false,
      reason:
        "尚未設定授權名單（Bootstrap 模式）。\n請先傳送 `/whoami` 取得你的 `open_id`，再填入 `.env` 的 `ALLOW_OPEN_IDS=...` 後重啟服務。",
    };
  }

  if (openId && cfg.allowOpenIds.has(openId)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason:
      "你不在目前 Bot 的授權名單（`ALLOW_OPEN_IDS`）內。\n若你是管理員，可先傳送 `/whoami` 取得 `open_id` 並加入 `.env`。",
  };
}

export type WorkDirResolveResult =
  | { ok: true; resolvedPath: string }
  | { ok: false; error: string };

function isPathWithinRoot(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveAllowedWorkDir(
  requestedPath: string,
  currentCwd: string,
  allowedRoots: string[],
): WorkDirResolveResult {
  const trimmed = requestedPath.trim();
  if (!trimmed) {
    return { ok: false, error: "請提供目標資料夾路徑，例如：`/cwd ~/workspace/my-app`" };
  }

  const expanded = expandHomePath(trimmed);
  const candidate = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(currentCwd, expanded);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(candidate);
  } catch {
    return { ok: false, error: `找不到目錄：\`${candidate}\`` };
  }

  if (!stat.isDirectory()) {
    return { ok: false, error: `目標不是資料夾：\`${candidate}\`` };
  }

  let targetReal: string;
  try {
    targetReal = fs.realpathSync(candidate);
  } catch {
    return { ok: false, error: `無法解析實際路徑：\`${candidate}\`` };
  }

  const validRoots: string[] = [];
  for (const root of allowedRoots) {
    try {
      const rootExpanded = path.resolve(expandHomePath(root));
      if (fs.existsSync(rootExpanded)) {
        validRoots.push(fs.realpathSync(rootExpanded));
      }
    } catch {
      // Ignore unreachable roots while validating against valid ones.
    }
  }

  if (validRoots.length === 0) {
    return {
      ok: false,
      error: "目前沒有任何有效的 `ALLOWED_WORK_DIRS` 根目錄，請檢查 `.env` 設定。",
    };
  }

  const allowed = validRoots.some((rootReal) =>
    isPathWithinRoot(rootReal, targetReal),
  );
  if (!allowed) {
    return {
      ok: false,
      error: `目錄超出允許範圍：\`${targetReal}\`\n允許的根目錄：\n${validRoots
        .map((r) => `- \`${r}\``)
        .join("\n")}`,
    };
  }

  return { ok: true, resolvedPath: targetReal };
}

const DESTRUCTIVE_BASH_PATTERNS: RegExp[] = [
  // rm with recursive+force targeting root, home, or wildcard root
  /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*\s+-[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*\s+-[a-zA-Z]*[rR][a-zA-Z]*|-[a-zA-Z]*[rR]f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*)\s+(?:\/(?:\s|$|\*)|~(?:\/|\s|$)|\$HOME(?:\/|\s|$)|\/\*\s*$|\.\.(?:\/|\s|$))/,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;\s*:/,
  /\b(?:shutdown|reboot|halt|poweroff)\b/i,
  /\bdiskutil\s+erase(?:Disk|Volume)\b/i,
  /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i,
];

export function isDestructiveBashCommand(command: string): boolean {
  if (!command) return false;
  return DESTRUCTIVE_BASH_PATTERNS.some((pattern) => pattern.test(command));
}
