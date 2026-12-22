import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentKind, ApprovalMode, ChatSession, Region } from "./types.js";

export interface SessionDefaults {
  agent: AgentKind;
  cwd: string;
  approvalMode?: ApprovalMode;
}

export class SessionStore {
  private readonly filePath: string;
  private readonly sessions = new Map<string, ChatSession>();

  constructor(private readonly dataDir: string) {
    this.filePath = path.join(dataDir, "sessions.json");
    this.load();
  }

  static makeKey(scope: string, chatId: string): string {
    return `${scope}:${chatId}`;
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      return;
    }

    let raw = "";
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("sessions.json root must be an object");
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (value && typeof value === "object" && !Array.isArray(value)) {
          this.sessions.set(key, value as ChatSession);
        }
      }
    } catch {
      const backupPath = path.join(
        this.dataDir,
        `sessions.corrupt.${Date.now()}.json`,
      );
      try {
        fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
        fs.renameSync(this.filePath, backupPath);
      } catch {
        // Ignore backup errors and start cleanly in memory.
      }
      this.sessions.clear();
    }
  }

  private save(): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const payload = Object.fromEntries(this.sessions.entries());
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${crypto
      .randomBytes(4)
      .toString("hex")}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Ignore chmod issues on unsupported filesystems.
    }
  }

  get(key: string): ChatSession | undefined {
    const found = this.sessions.get(key);
    return found ? { ...found } : undefined;
  }

  getOrCreate(
    region: Region,
    chatId: string,
    defaults: SessionDefaults,
    scope?: string,
  ): ChatSession {
    const key = SessionStore.makeKey(scope ?? region, chatId);
    const existing = this.sessions.get(key);
    if (existing) {
      return { ...existing };
    }
    const created: ChatSession = {
      key,
      region,
      chatId,
      agent: defaults.agent,
      cwd: defaults.cwd,
      approvalMode: defaults.approvalMode,
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(key, created);
    this.save();
    return { ...created };
  }

  update(
    key: string,
    patch: Partial<Omit<ChatSession, "key" | "region" | "chatId">>,
  ): ChatSession | undefined {
    const existing = this.sessions.get(key);
    if (!existing) return undefined;
    const updated: ChatSession = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(key, updated);
    this.save();
    return { ...updated };
  }

  resetSessions(key: string): ChatSession | undefined {
    return this.update(key, {
      claudeSessionId: undefined,
      codexThreadId: undefined,
    });
  }
}
