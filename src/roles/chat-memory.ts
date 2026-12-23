import fs from "node:fs";
import path from "node:path";

export interface ChatMemoryEntry {
  ts: string;
  senderType: "user" | "bot";
  senderName: string;
  text: string;
  imagePath?: string;
}

type ChatMemoryMap = Record<string, ChatMemoryEntry[]>;

/**
 * Shared rolling per-group conversation memory across ALL bots inside the same Lark chat.
 * Persists atomically to `data/chat-memory.json` so Bot B remembers what the boss and Bot A
 * were just discussing even on short follow-ups like "@文案生成 出圖" or "@法務專員 第三條呢".
 */
export class ChatContextMemory {
  private readonly filePath: string;
  private readonly maxPerChat: number;
  private store: ChatMemoryMap = {};

  constructor(dataDir: string, maxPerChat = 20) {
    this.filePath = path.join(dataDir, "chat-memory.json");
    this.maxPerChat = maxPerChat;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.store = {};
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.store = parsed as ChatMemoryMap;
      }
    } catch {
      this.store = {};
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.store, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  record(chatId: string, entry: Omit<ChatMemoryEntry, "ts">): void {
    if (!chatId || !entry.text.trim()) return;
    const list = this.store[chatId] ?? [];
    list.push({
      ...entry,
      ts: new Date().toISOString(),
      text: entry.text.trim().slice(0, 1200),
    });
    if (list.length > this.maxPerChat) {
      list.splice(0, list.length - this.maxPerChat);
    }
    this.store[chatId] = list;
    this.save();
  }

  getRecent(chatId: string, limit = 12): ChatMemoryEntry[] {
    const list = this.store[chatId] ?? [];
    return list.slice(Math.max(0, list.length - limit));
  }

  formatTranscript(chatId: string, limit = 12): string {
    const items = this.getRecent(chatId, limit);
    if (items.length === 0) return "";
    return items
      .map((item) => {
        const time = item.ts.slice(11, 16);
        const roleTag = item.senderType === "bot" ? `[同事 ${item.senderName}]` : `[老闆/成員]`;
        return `${time} ${roleTag}: ${item.text}${item.imagePath ? ` (附圖: ${path.basename(item.imagePath)})` : ""}`;
      })
      .join("\n");
  }

  clear(chatId: string): void {
    delete this.store[chatId];
    this.save();
  }
}
