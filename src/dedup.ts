export class MessageDeduplicator {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs: number = 10 * 60 * 1000,
    private readonly maxEntries: number = 5000,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  isDuplicate(key: string): boolean {
    if (!key) return false;
    const now = this.nowFn();
    this.pruneExpired(now);

    const seenAt = this.seen.get(key);
    if (seenAt !== undefined && now - seenAt < this.ttlMs) {
      return true;
    }

    this.seen.set(key, now);
    this.enforceMaxEntries();
    return false;
  }

  private pruneExpired(now: number): void {
    for (const [key, seenAt] of this.seen) {
      if (now - seenAt >= this.ttlMs) {
        this.seen.delete(key);
      } else {
        // Map preserves insertion order; older entries appear first.
        break;
      }
    }
  }

  private enforceMaxEntries(): void {
    while (this.seen.size > this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey === undefined) break;
      this.seen.delete(oldestKey);
    }
  }

  get size(): number {
    return this.seen.size;
  }
}
