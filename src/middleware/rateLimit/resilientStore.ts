// src/middleware/rateLimit/resilientStore.ts
//
// express-rate-limit store that keeps counters in Redis so every backend
// instance shares them, and degrades gracefully when Redis is unreachable.

import { MemoryStore } from "express-rate-limit";
import type { ClientRateLimitInfo, Options, Store } from "express-rate-limit";
import config from "../../config";
import {
  getRateLimitRedis,
  isRedisConfigured,
  noteRedisFailure,
} from "../../shared/redis/rateLimitRedis";

export class ResilientStore implements Store {
  // True when counters only live in this process (no Redis configured).
  localKeys = !isRedisConfigured();

  // Public: express-rate-limit uses it to detect limiters sharing counters.
  readonly prefix: string;
  private readonly fallback = new MemoryStore();
  private windowMs = 15 * 60 * 1000;

  /** `name` keeps every limiter's counters apart inside Redis. */
  constructor(name: string) {
    this.prefix = `${config.redis.keyPrefix}rl:${name}:`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.fallback.init(options);
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const redis = await getRateLimitRedis();

    if (redis) {
      try {
        const [totalHits, ttlMs] = await redis.rlIncrement(
          this.prefix + key,
          this.windowMs
        );

        return { totalHits, resetTime: new Date(Date.now() + ttlMs) };
      } catch (err) {
        noteRedisFailure(err);
      }
    }

    // Redis is configured but unavailable.
    if (isRedisConfigured() && config.rateLimit.onRedisError === "allow") {
      return {
        totalHits: 1,
        resetTime: new Date(Date.now() + this.windowMs),
      };
    }

    return this.fallback.increment(key);
  }

  async decrement(key: string): Promise<void> {
    const redis = await getRateLimitRedis();

    if (redis) {
      try {
        await redis.rlDecrement(this.prefix + key);
        return;
      } catch (err) {
        noteRedisFailure(err);
      }
    }

    await this.fallback.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    const redis = await getRateLimitRedis();

    if (redis) {
      try {
        await redis.del(this.prefix + key);
      } catch (err) {
        noteRedisFailure(err);
      }
    }

    await this.fallback.resetKey(key);
  }
}
