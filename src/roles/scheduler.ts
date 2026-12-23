import fs from "node:fs";
import path from "node:path";

export type SchedulePlatform = "x" | "threads" | "xhs" | "youtube" | "douyin";

export interface ScheduledPost {
  id: string;
  platform: SchedulePlatform;
  chatId: string;
  title: string;
  body: string;
  mediaPath?: string;
  publishAtIso: string;
  status: "pending" | "notified" | "published" | "cancelled";
  createdAt: string;
  createdBy: string;
}

/**
 * Lightweight atomic JSON schedule queue for 定點發佈 / 自動發佈.
 * Ensures zero lost posts across restarts while keeping publishing human-approved
 * until platform-specific OAuth posting APIs are explicitly connected.
 */
export class ScheduleStore {
  private readonly filePath: string;
  private items: ScheduledPost[] = [];

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "schedules.json");
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.items = [];
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      this.items = Array.isArray(raw) ? (raw as ScheduledPost[]) : [];
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  add(entry: Omit<ScheduledPost, "id" | "status" | "createdAt">): ScheduledPost {
    const post: ScheduledPost = {
      ...entry,
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.items.push(post);
    this.save();
    return post;
  }

  list(platform?: SchedulePlatform): ScheduledPost[] {
    const filtered = platform
      ? this.items.filter((i) => i.platform === platform)
      : this.items;
    return filtered.sort((a, b) => Date.parse(a.publishAtIso) - Date.parse(b.publishAtIso));
  }

  getDue(nowMs: number = Date.now()): ScheduledPost[] {
    return this.items.filter(
      (i) => i.status === "pending" && Date.parse(i.publishAtIso) <= nowMs,
    );
  }

  markStatus(id: string, status: ScheduledPost["status"]): ScheduledPost | undefined {
    const target = this.items.find((i) => i.id === id);
    if (!target) return undefined;
    target.status = status;
    this.save();
    return target;
  }
}
