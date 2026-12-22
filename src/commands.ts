import type {
  ApprovalMode,
  IncomingAttachment,
  IncomingMessage,
  MessageMention,
} from "./types.js";

export type ParsedCommand =
  | { type: "help" }
  | { type: "status" }
  | { type: "whoami" }
  | { type: "claude"; model?: string }
  | { type: "codex"; model?: string }
  | { type: "dual"; prompt: string }
  | { type: "cwd"; path: string }
  | { type: "new" }
  | { type: "stop" }
  | { type: "allow"; requestId?: string }
  | { type: "deny"; requestId?: string }
  | { type: "mode"; mode?: ApprovalMode; raw?: string }
  | { type: "prompt"; prompt: string };

export function getCommandName(cmd: ParsedCommand): string | null {
  return cmd.type === "prompt" ? null : cmd.type;
}

export function extractMessageText(
  messageType: string,
  rawContent: string,
): { text: string; attachments: IncomingAttachment[] } {
  const attachments: IncomingAttachment[] = [];
  if (!rawContent) return { text: "", attachments };

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawContent) as Record<string, unknown>;
  } catch {
    return {
      text: messageType === "text" ? rawContent.trim() : "",
      attachments,
    };
  }

  if (messageType === "text") {
    const text = typeof parsed.text === "string" ? parsed.text : "";
    return { text, attachments };
  }

  if (messageType === "image") {
    const imageKey =
      typeof parsed.image_key === "string" ? parsed.image_key : "";
    if (imageKey) {
      attachments.push({ type: "image", fileKey: imageKey });
    }
    return { text: "", attachments };
  }

  if (messageType === "file") {
    const fileKey = typeof parsed.file_key === "string" ? parsed.file_key : "";
    const fileName =
      typeof parsed.file_name === "string" ? parsed.file_name : undefined;
    if (fileKey) {
      attachments.push({ type: "file", fileKey, fileName });
    }
    return { text: "", attachments };
  }

  if (messageType === "post") {
    const localeBody = pickPostLocaleBody(parsed);
    if (!localeBody) {
      return { text: "", attachments };
    }
    const lines: string[] = [];
    if (typeof localeBody.title === "string" && localeBody.title.trim()) {
      lines.push(localeBody.title.trim());
    }
    const contentRows = Array.isArray(localeBody.content)
      ? localeBody.content
      : [];
    for (const row of contentRows) {
      if (!Array.isArray(row)) continue;
      let line = "";
      for (const el of row) {
        if (!el || typeof el !== "object") continue;
        const item = el as Record<string, unknown>;
        const tag = item.tag;
        if (tag === "text" && typeof item.text === "string") {
          line += item.text;
        } else if (tag === "a") {
          const label = typeof item.text === "string" ? item.text : "";
          const href = typeof item.href === "string" ? item.href : "";
          line += href ? `${label} (${href})` : label;
        } else if (tag === "at") {
          const userName =
            typeof item.user_name === "string" ? `@${item.user_name}` : "";
          line += userName;
        } else if (tag === "img" && typeof item.image_key === "string") {
          attachments.push({ type: "image", fileKey: item.image_key });
        } else if (tag === "code_block" && typeof item.text === "string") {
          line += `\n\`\`\`\n${item.text}\n\`\`\`\n`;
        }
      }
      if (line.trim()) lines.push(line.trim());
    }
    return { text: lines.join("\n"), attachments };
  }

  return { text: "", attachments };
}

function pickPostLocaleBody(
  parsed: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (Array.isArray(parsed.content)) {
    return parsed;
  }
  for (const locale of ["zh_cn", "zh_tw", "en_us", "ja_jp"]) {
    const candidate = parsed[locale];
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      return candidate as Record<string, unknown>;
    }
  }
  for (const value of Object.values(parsed)) {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Array.isArray((value as Record<string, unknown>).content)
    ) {
      return value as Record<string, unknown>;
    }
  }
  return undefined;
}

export function stripBotMentions(
  text: string,
  mentions?: MessageMention[],
): string {
  let out = text;
  if (mentions && mentions.length > 0) {
    for (const mention of mentions) {
      if (mention.key) {
        out = out.split(mention.key).join(" ");
      }
    }
  }
  out = out.replace(/@_user_\d+\b/g, " ");
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .join("\n")
    .trim();
}

export function isBotMentioned(
  msg: IncomingMessage,
  botOpenId?: string,
): boolean {
  if (msg.chatType === "p2p") return true;
  if (botOpenId) {
    return msg.mentions.some((m) => m.openId === botOpenId);
  }
  return msg.mentions.length > 0;
}

export function parseCommand(rawText: string): ParsedCommand {
  const text = rawText.trim();
  if (!text.startsWith("/")) {
    return { type: "prompt", prompt: text };
  }

  const firstSpace = text.search(/\s/);
  const head = (firstSpace === -1 ? text : text.slice(0, firstSpace))
    .slice(1)
    .toLowerCase();
  const rest = firstSpace === -1 ? "" : text.slice(firstSpace).trim();

  switch (head) {
    case "help":
      return { type: "help" };
    case "status":
      return { type: "status" };
    case "whoami":
      return { type: "whoami" };
    case "new":
    case "reset":
      return { type: "new" };
    case "stop":
    case "abort":
    case "cancel":
      return { type: "stop" };
    case "allow":
    case "approve":
      return { type: "allow", requestId: rest || undefined };
    case "deny":
    case "reject":
      return { type: "deny", requestId: rest || undefined };
    case "claude":
      return { type: "claude", model: rest || undefined };
    case "codex":
      return { type: "codex", model: rest || undefined };
    case "dual":
      return { type: "dual", prompt: rest };
    case "cwd":
    case "cd":
      return { type: "cwd", path: rest };
    case "mode": {
      const normalized = rest.toLowerCase();
      if (
        normalized === "card" ||
        normalized === "auto" ||
        normalized === "readonly"
      ) {
        return { type: "mode", mode: normalized };
      }
      return { type: "mode", raw: rest || undefined };
    }
    default:
      return { type: "prompt", prompt: text };
  }
}
