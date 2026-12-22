interface QueuedTask {
  fn: (signal: AbortSignal) => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface ChatQueueState {
  running: boolean;
  controller: AbortController | null;
  pending: QueuedTask[];
}

export interface EnqueueResult {
  position: number;
  done: Promise<void>;
}

export interface AbortResult {
  abortedRunning: boolean;
  clearedPending: number;
}

export class ChatQueue {
  private readonly states = new Map<string, ChatQueueState>();

  private getState(chatKey: string): ChatQueueState {
    let state = this.states.get(chatKey);
    if (!state) {
      state = { running: false, controller: null, pending: [] };
      this.states.set(chatKey, state);
    }
    return state;
  }

  getQueueLength(chatKey: string): number {
    const state = this.states.get(chatKey);
    if (!state) return 0;
    return state.pending.length;
  }

  isRunning(chatKey: string): boolean {
    return Boolean(this.states.get(chatKey)?.running);
  }

  enqueue(
    chatKey: string,
    fn: (signal: AbortSignal) => Promise<void>,
  ): EnqueueResult {
    const state = this.getState(chatKey);
    const position = state.running ? state.pending.length + 1 : 0;

    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    state.pending.push({ fn, resolve, reject });
    if (!state.running) {
      void this.drain(chatKey);
    }

    return { position, done };
  }

  private async drain(chatKey: string): Promise<void> {
    const state = this.states.get(chatKey);
    if (!state || state.running) return;

    state.running = true;
    try {
      while (state.pending.length > 0) {
        const next = state.pending.shift()!;
        const controller = new AbortController();
        state.controller = controller;
        try {
          await next.fn(controller.signal);
          next.resolve();
        } catch (err) {
          next.reject(err);
        } finally {
          if (state.controller === controller) {
            state.controller = null;
          }
        }
      }
    } finally {
      state.running = false;
      state.controller = null;
      if (state.pending.length === 0) {
        this.states.delete(chatKey);
      }
    }
  }

  abort(chatKey: string): AbortResult {
    const state = this.states.get(chatKey);
    if (!state) {
      return { abortedRunning: false, clearedPending: 0 };
    }

    const clearedPending = state.pending.length;
    while (state.pending.length > 0) {
      const skipped = state.pending.shift()!;
      skipped.resolve();
    }

    let abortedRunning = false;
    if (state.controller && !state.controller.signal.aborted) {
      state.controller.abort(new Error("Aborted by /stop"));
      abortedRunning = true;
    }

    return { abortedRunning, clearedPending };
  }

  abortAll(): void {
    for (const chatKey of Array.from(this.states.keys())) {
      this.abort(chatKey);
    }
  }
}
