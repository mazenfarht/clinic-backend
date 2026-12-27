// src/shared/redis/rateLimitRedis.ts
//
// One shared Redis connection, used only for rate-limit counters.
//
// Design rule: Redis being down must never take the API down or lock users out.
//  - commands fail fast (no offline queue), so a request is never held up
//  - after a failure we skip Redis for a short cool-down instead of retrying on
//    every request
//  - the caller (ResilientStore) then falls back to local counters

import Redis from "ioredis";
import config from "../../config";
import { logger } from "../../middleware/requestLogger.middleware";

export type RateLimitRedis = Redis & {
  /** INCR + set the expiry on the first hit. Returns [hits, ttlMs]. */
  rlIncrement(key: string, windowMs: number): Promise<[number, number]>;
  /** DECR, never below zero. */
  rlDecrement(key: string): Promise<number>;
};

const INCREMENT_LUA = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {hits, ttl}
`;

const DECREMENT_LUA = `
local v = redis.call('GET', KEYS[1])
if v and tonumber(v) > 0 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;

// After a failure, do not try Redis again for this long.
const RETRY_COOLDOWN_MS = 2000;

let client: RateLimitRedis | null = null;
let lastFailureAt = 0;
let reportedDown = false;

export function isRedisConfigured(): boolean {
  return config.redis.url !== "";
}

/** Records a Redis problem. Logs once per outage, not once per request. */
export function noteRedisFailure(err: unknown): void {
  lastFailureAt = Date.now();

  if (!reportedDown) {
    reportedDown = true;
    logger.warn(
      `[RateLimit] Redis unavailable - using ${
        config.rateLimit.onRedisError === "allow"
          ? "no rate limiting"
          : "per-process in-memory counters"
      } until it recovers`,
      { error: err instanceof Error ? err.message : String(err) }
    );
  }
}

function noteRedisRecovered(): void {
  lastFailureAt = 0;

  if (reportedDown) {
    reportedDown = false;
    logger.info("[RateLimit] Redis connection restored - shared counters active");
  }
}

function createClient(): RateLimitRedis {
  const redis = new Redis(config.redis.url, {
    lazyConnect: true,
    // Fail immediately while disconnected instead of queueing commands.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: config.redis.connectTimeoutMs,
    commandTimeout: config.redis.commandTimeoutMs,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  }) as RateLimitRedis;

  // Without a listener an 'error' event would crash the process.
  redis.on("error", (err) => noteRedisFailure(err));
  redis.on("ready", noteRedisRecovered);

  redis.defineCommand("rlIncrement", { numberOfKeys: 1, lua: INCREMENT_LUA });
  redis.defineCommand("rlDecrement", { numberOfKeys: 1, lua: DECREMENT_LUA });

  return redis;
}

/**
 * Returns a connected client, or null when Redis is not configured or not
 * reachable right now. Never throws and never waits long.
 */
export async function getRateLimitRedis(): Promise<RateLimitRedis | null> {
  if (!isRedisConfigured()) return null;

  if (!client) client = createClient();

  const current = client;
  // `status` changes while we await, so read it through a function.
  const status = (): string => current.status;

  if (status() === "ready") return current;

  if (Date.now() - lastFailureAt < RETRY_COOLDOWN_MS) return null;

  // First use: open the connection and wait for it (bounded by the timeout).
  if (status() === "wait") {
    try {
      await current.connect();
      return status() === "ready" ? current : null;
    } catch (err) {
      noteRedisFailure(err);
      return null;
    }
  }

  // Already connecting (a burst of first requests): wait briefly for it.
  if (status() === "connecting" || status() === "connect") {
    const ready = await new Promise<boolean>((resolve) => {
      const done = (value: boolean) => {
        clearTimeout(timer);
        current.off("ready", onReady);
        resolve(value);
      };
      const onReady = () => done(true);
      const timer = setTimeout(
        () => done(false),
        config.redis.connectTimeoutMs
      );
      current.once("ready", onReady);
    });

    if (!ready) noteRedisFailure(new Error("Redis connection timed out"));
    return ready ? current : null;
  }

  // 'reconnecting' / 'end': ioredis is retrying in the background.
  return null;
}

/** Closes the connection (graceful shutdown, test teardown). */
export async function closeRateLimitRedis(): Promise<void> {
  if (!client) return;

  const current = client;
  client = null;

  try {
    await current.quit();
  } catch {
    current.disconnect();
  }
}
