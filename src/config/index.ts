// src/config/index.ts

import prisma, { assertDatabaseRoles } from "./database";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`[Config] Missing required environment variable: ${key}`);
  }
  return value;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

function optionalIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) {
    throw new Error(
      `[Config] Environment variable ${key} must be an integer, got: "${raw}"`
    );
  }
  return parsed;
}

// The admin secret must not be reused for clinic tokens: sharing it would
// defeat the separation between the two token families.
function optionalBoolEnv(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  if (["true", "1", "yes", "on"].includes(raw.toLowerCase())) return true;
  if (["false", "0", "no", "off"].includes(raw.toLowerCase())) return false;
  throw new Error(
    `[Config] Environment variable ${key} must be true or false, got: "${raw}"`
  );
}

/** Reads `key`, then the legacy name `legacyKey`, then the fallback. */
function optionalIntEnvWithLegacy(
  key: string,
  legacyKey: string,
  fallback: number
): number {
  return process.env[key]
    ? optionalIntEnv(key, fallback)
    : optionalIntEnv(legacyKey, fallback);
}

function optionalChoiceEnv<T extends string>(
  key: string,
  choices: readonly T[],
  fallback: T
): T {
  const raw = process.env[key];
  if (!raw) return fallback;
  if ((choices as readonly string[]).includes(raw)) return raw as T;
  throw new Error(
    `[Config] Environment variable ${key} must be one of ${choices.join(", ")}, got: "${raw}"`
  );
}

function assertAdminSecretIsDistinct(): void {
  const admin = requireEnv("ADMIN_JWT_SECRET");
  if (
    admin === process.env.JWT_SECRET ||
    admin === process.env.JWT_REFRESH_SECRET
  ) {
    throw new Error(
      "[Config] ADMIN_JWT_SECRET must be different from JWT_SECRET and JWT_REFRESH_SECRET"
    );
  }
}

// ---------------------------------------------------------------------------
// Config object — built once, exported as a frozen object so no module can
// mutate it at runtime.
// ---------------------------------------------------------------------------

function buildConfig() {
  assertAdminSecretIsDistinct();

  return Object.freeze({
    env: optionalEnv("NODE_ENV", "development") as
      | "development"
      | "production"
      | "test",
    isProduction: process.env.NODE_ENV === "production",
    isDevelopment: process.env.NODE_ENV === "development",
    isTest: process.env.NODE_ENV === "test",

    server: Object.freeze({
      port: optionalIntEnv("PORT", 5000),
      host: optionalEnv("HOST", "0.0.0.0"),
    }),

    database: Object.freeze({
      url: requireEnv("DATABASE_URL"),
      platformUrl: requireEnv("PLATFORM_DATABASE_URL"),
    }),

    jwt: Object.freeze({
      secret: requireEnv("JWT_SECRET"),
      expiresIn: optionalEnv("JWT_EXPIRES_IN", "15m"),
      refreshSecret: requireEnv("JWT_REFRESH_SECRET"),
      refreshExpiresIn: optionalEnv("JWT_REFRESH_EXPIRES_IN", "30d"),
    }),

    // Platform admin (super admin) tokens. A separate secret from `jwt` so a
    // clinic token can never be accepted as an admin token and vice versa.
    // No refresh token: the admin logs in again when this expires.
    adminJwt: Object.freeze({
      secret: requireEnv("ADMIN_JWT_SECRET"),
      expiresIn: optionalEnv("ADMIN_JWT_EXPIRES_IN", "8h"),
    }),

    bcrypt: Object.freeze({
      saltRounds: optionalIntEnv("BCRYPT_SALT_ROUNDS", 12),
    }),

    // Shared store for rate-limit counters. Optional: without REDIS_URL each
    // process keeps its own in-memory counters (fine for one instance only).
    redis: Object.freeze({
      url: optionalEnv("REDIS_URL", ""),
      keyPrefix: optionalEnv("REDIS_KEY_PREFIX", "clinic:"),
      connectTimeoutMs: optionalIntEnv("REDIS_CONNECT_TIMEOUT_MS", 2000),
      commandTimeoutMs: optionalIntEnv("REDIS_COMMAND_TIMEOUT_MS", 1000),
    }),

    rateLimit: Object.freeze({
      // Limits are always off in the automated test run unless a test turns
      // them on explicitly.
      enabled: optionalBoolEnv(
        "RATE_LIMIT_ENABLED",
        process.env.NODE_ENV !== "test"
      ),
      // What to do when Redis cannot be reached:
      //   memory - keep limiting with per-process counters (default)
      //   allow  - stop limiting until Redis is back
      onRedisError: optionalChoiceEnv(
        "RATE_LIMIT_ON_REDIS_ERROR",
        ["memory", "allow"] as const,
        "memory"
      ),
      windowMs: optionalIntEnv("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000), // 15 minutes

      // Layer 1 - per IP, every request. An abuse backstop, deliberately
      // generous: a whole clinic can share one public IP.
      // RATE_LIMIT_MAX is the old name of this setting.
      max: optionalIntEnvWithLegacy("RATE_LIMIT_IP_MAX", "RATE_LIMIT_MAX", 1500),

      // Layer 2 - authenticated requests, per user and per clinic.
      userMax: optionalIntEnv("RATE_LIMIT_USER_MAX", 1000),
      clinicMax: optionalIntEnv("RATE_LIMIT_CLINIC_MAX", 6000),

      // Login: failed attempts per account, plus all attempts per IP.
      login: Object.freeze({
        windowMs: optionalIntEnv("RATE_LIMIT_LOGIN_WINDOW_MS", 15 * 60 * 1000),
        accountMax: optionalIntEnv("RATE_LIMIT_LOGIN_ACCOUNT_MAX", 10),
        ipMax: optionalIntEnv("RATE_LIMIT_LOGIN_IP_MAX", 100),
      }),

      // Refresh: separate policy. A session refreshes about once per access
      // token lifetime, so these can be much more generous than login.
      refresh: Object.freeze({
        windowMs: optionalIntEnv("RATE_LIMIT_REFRESH_WINDOW_MS", 15 * 60 * 1000),
        accountMax: optionalIntEnv("RATE_LIMIT_REFRESH_ACCOUNT_MAX", 30),
        ipMax: optionalIntEnv("RATE_LIMIT_REFRESH_IP_MAX", 300),
      }),

      adminAuthMax: optionalIntEnv("RATE_LIMIT_ADMIN_AUTH_MAX", 10),
      adminWriteMax: optionalIntEnv("RATE_LIMIT_ADMIN_WRITE_MAX", 30),
      publicWriteMax: optionalIntEnv("RATE_LIMIT_PUBLIC_WRITE_MAX", 20),
      waitingScreenMax: optionalIntEnv("RATE_LIMIT_WAITING_SCREEN_MAX", 60),
      waitingScreenWindowMs: optionalIntEnv(
        "RATE_LIMIT_WAITING_SCREEN_WINDOW_MS",
        60 * 1000
      ),
    }),

    cors: Object.freeze({
      origin: optionalEnv("CORS_ORIGIN", "http://localhost:3000")
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    }),

    clinic: Object.freeze({
      timezone: optionalEnv("CLINIC_TIMEZONE", "Africa/Cairo"),
    }),

    logs: Object.freeze({
      level: optionalEnv("LOG_LEVEL", "info"),
      dir: optionalEnv("LOG_DIR", "logs"),
    }),
  });
}

// ---------------------------------------------------------------------------
// Export type so other modules can type-hint config without importing the
// value (useful for mocking in tests).
// ---------------------------------------------------------------------------
export type AppConfig = ReturnType<typeof buildConfig>;

// ---------------------------------------------------------------------------
// Singleton — validate and freeze once when the module is first imported.
// Any missing required variable throws here, before the HTTP server starts.
// ---------------------------------------------------------------------------
const config: AppConfig = buildConfig();

export default config;

// ---------------------------------------------------------------------------
// Database connectivity check.
// Called explicitly by server.ts during startup — not at import time.
// ---------------------------------------------------------------------------
export async function connectDatabase(): Promise<void> {
  await prisma.$connect();
  await assertDatabaseRoles();
  console.info("[Database] Connection established successfully.");
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
  console.info("[Database] Connection closed.");
}
