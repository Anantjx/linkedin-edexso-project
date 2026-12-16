/**
 * Small fixed-window limiter. Keeps memory bounded by pruning expired entries
 * opportunistically; no external store, so it is per-process. Run one instance
 * per deployment, or put a shared limiter at the proxy for multi-instance setups.
 */
export class FixedWindowLimiter {
  constructor({ windowMs = 60_000, max = 10 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.entries = new Map();
  }

  prune(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (now - entry.start >= this.windowMs) this.entries.delete(key);
    }
  }

  /** Record a hit and report whether it is allowed. */
  hit(key, now = Date.now()) {
    if (this.entries.size > 5_000) this.prune(now);
    const entry = this.entries.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      this.entries.set(key, { start: now, count: 1 });
      return { allowed: true, remaining: this.max - 1, retryAfterMs: 0 };
    }
    entry.count += 1;
    if (entry.count > this.max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: this.windowMs - (now - entry.start)
      };
    }
    return { allowed: true, remaining: this.max - entry.count, retryAfterMs: 0 };
  }

  isBlocked(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return { blocked: false, retryAfterMs: 0 };
    if (now - entry.start >= this.windowMs) {
      this.entries.delete(key);
      return { blocked: false, retryAfterMs: 0 };
    }
    return {
      blocked: entry.count >= this.max,
      retryAfterMs: this.windowMs - (now - entry.start)
    };
  }

  reset(key) {
    this.entries.delete(key);
  }
}
