import { ApiError } from './errors.ts';

export type RateLimitOptions = { windowMs?: number; ipLimit?: number; emailLimit?: number; maxKeys?: number; now?: () => number };
type Bucket = { count: number; expiresAt: number };

export class AuthRateLimiter {
  private buckets = new Map<string, Bucket>();
  private windowMs: number;
  private ipLimit: number;
  private emailLimit: number;
  private maxKeys: number;
  private now: () => number;

  constructor(options: RateLimitOptions = {}) {
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
    this.ipLimit = options.ipLimit ?? 20;
    this.emailLimit = options.emailLimit ?? 10;
    this.maxKeys = options.maxKeys ?? 10000;
    this.now = options.now ?? Date.now;
    if (![this.windowMs, this.ipLimit, this.emailLimit, this.maxKeys].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Rate limits must be positive integers.');
  }

  consume(ip: string, email: string): void {
    const now = this.now();
    for (const [key, bucket] of this.buckets) if (bucket.expiresAt <= now) this.buckets.delete(key);
    const keys = [{ key: `ip:${ip}`, limit: this.ipLimit }, { key: `email:${email.toLowerCase()}`, limit: this.emailLimit }];
    for (const entry of keys) {
      const bucket = this.buckets.get(entry.key);
      if (bucket && bucket.count >= entry.limit) throw new ApiError(429, 'rate_limited', 'Too many attempts. Try again later.', Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000)));
    }
    const missing = keys.filter(entry => !this.buckets.has(entry.key)).length;
    if (this.buckets.size + missing > this.maxKeys) throw new ApiError(429, 'rate_limited', 'Too many attempts. Try again later.', Math.ceil(this.windowMs / 1000));
    for (const entry of keys) {
      const bucket = this.buckets.get(entry.key) ?? { count: 0, expiresAt: now + this.windowMs };
      bucket.count += 1;
      this.buckets.set(entry.key, bucket);
    }
  }
}
