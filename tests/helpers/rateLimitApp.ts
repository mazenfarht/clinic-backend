// Loads an independent copy of the Express app (its own limiters, its own Redis
// connection) with the given environment, the way a separate backend instance
// would be started. The environment is restored right after loading because
// the configuration is read once, at import time.

import type { Application } from "express";

export interface TestApp {
  app: Application;
  close: () => Promise<void>;
}

export function loadApp(env: Record<string, string>): TestApp {
  const previous: Record<string, string | undefined> = {};

  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }

  let app!: Application;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let redisModule: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let databaseModule: any;

  jest.isolateModules(() => {
    app = require("../../src/app").default;
    redisModule = require("../../src/shared/redis/rateLimitRedis");
    databaseModule = require("../../src/config/database");
  });

  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  return {
    app,
    close: async () => {
      await redisModule.closeRateLimitRedis();
      await databaseModule.default.$disconnect();
    },
  };
}

/** Settings every rate-limit test needs: limits on, small windows not needed. */
export function limitsOn(extra: Record<string, string> = {}): Record<string, string> {
  return { RATE_LIMIT_ENABLED: "true", ...extra };
}
