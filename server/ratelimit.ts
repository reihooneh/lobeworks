// Token-bucket rate limiter keyed by client. Bounded memory: the oldest
// buckets are dropped once the map holds `maxKeys` clients.
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly capacity: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}

  take(key: string, now = Date.now()): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    }
    const refill = ((now - b.at) / this.windowMs) * this.capacity;
    b.tokens = Math.min(this.capacity, b.tokens + refill);
    b.at = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}
