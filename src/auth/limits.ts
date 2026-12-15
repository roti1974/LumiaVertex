import type { Clock } from '../clock.js';

export interface IpLimiter {
  /** Records a hit and returns false when the key is over its limit. */
  hit(key: string): boolean;
}

/** In-memory sliding window limiter using the injected clock. */
export function createIpLimiter(clock: Clock, max = 20, windowMs = 60_000): IpLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const now = clock.now().getTime();
      const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.every((t) => t <= now - windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}

export const LOCKOUT_FAILURES = 10;
export const LOCKOUT_WINDOW_MS = 15 * 60_000;
export const LOCKOUT_DURATION_MS = 15 * 60_000;
