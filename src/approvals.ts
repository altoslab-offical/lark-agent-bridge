import crypto from "node:crypto";
import type { ApprovalDecision } from "./types.js";

interface PendingApproval {
  expectedOpenId: string;
  chatKey: string;
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
  cleanupAbort?: () => void;
}

export interface RequestApprovalParams {
  expectedOpenId: string;
  chatKey: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ResolveActionParams {
  requestId: string;
  operatorOpenId: string;
  approved: boolean;
}

export type ResolveActionResult =
  | { ok: true; approved: boolean; chatKey: string }
  | { ok: false; code: "NOT_FOUND" | "UNAUTHORIZED"; reason: string };

export class ApprovalManager {
  private readonly pending = new Map<string, PendingApproval>();

  requestApproval(params: RequestApprovalParams): {
    requestId: string;
    promise: Promise<ApprovalDecision>;
  } {
    const requestId = crypto.randomBytes(12).toString("hex");

    const promise = new Promise<ApprovalDecision>((resolve) => {
      const settle = (decision: ApprovalDecision) => {
        const entry = this.pending.get(requestId);
        if (!entry) return;
        this.pending.delete(requestId);
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        entry.resolve(decision);
      };

      const timer = setTimeout(() => {
        settle({ approved: false, reason: "審批逾時，已自動拒絕" });
      }, params.timeoutMs);
      timer.unref?.();

      let cleanupAbort: (() => void) | undefined;
      if (params.signal) {
        if (params.signal.aborted) {
          clearTimeout(timer);
          resolve({ approved: false, reason: "任務已中止" });
          return;
        }
        const onAbort = () => settle({ approved: false, reason: "任務已中止" });
        params.signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () =>
          params.signal?.removeEventListener("abort", onAbort);
      }

      this.pending.set(requestId, {
        expectedOpenId: params.expectedOpenId,
        chatKey: params.chatKey,
        resolve,
        timer,
        cleanupAbort,
      });
    });

    return { requestId, promise };
  }

  resolveAction(params: ResolveActionParams): ResolveActionResult {
    const entry = this.pending.get(params.requestId);
    if (!entry) {
      return {
        ok: false,
        code: "NOT_FOUND",
        reason: "此審批請求已過期或已處理完成。",
      };
    }

    if (params.operatorOpenId !== entry.expectedOpenId) {
      return {
        ok: false,
        code: "UNAUTHORIZED",
        reason: "只有發起此指令的使用者本人可以點擊允許或拒絕。",
      };
    }

    this.pending.delete(params.requestId);
    clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    entry.resolve({
      approved: params.approved,
      decidedBy: params.operatorOpenId,
      reason: params.approved ? "使用者已允許" : "使用者已拒絕",
    });

    return { ok: true, approved: params.approved, chatKey: entry.chatKey };
  }

  resolveLatestForChat(params: {
    chatKey: string;
    operatorOpenId: string;
    approved: boolean;
  }): ResolveActionResult {
    for (const [requestId, entry] of this.pending) {
      if (entry.chatKey === params.chatKey) {
        return this.resolveAction({
          requestId,
          operatorOpenId: params.operatorOpenId,
          approved: params.approved,
        });
      }
    }
    return {
      ok: false,
      code: "NOT_FOUND",
      reason: "目前這個對話沒有等待審批的請求。",
    };
  }

  cancelChat(chatKey: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.chatKey === chatKey) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, reason: "任務已中止" });
      }
    }
  }

  get size(): number {
    return this.pending.size;
  }
}
