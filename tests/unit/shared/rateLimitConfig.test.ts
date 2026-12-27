// Rate-limit and Redis settings read from the environment.
//
// Root cause of the flaky "Expected 1500, Received 100" failure: src/config/index.ts
// imports src/config/database.ts at the top, which constructs a PrismaClient. The
// generated Prisma client's constructor unconditionally calls Prisma's own bundled
// copy of dotenv to auto-load the project's .env file (conflictCheck: "none"), and
// dotenv only fills in keys that are not already own-properties of process.env. So
// when a test below deletes RATE_LIMIT_MAX from process.env to exercise the default,
// re-requiring src/config silently re-populates RATE_LIMIT_MAX from the developer's
// real .env file *before* buildConfig() ever reads it - leaking a local, unrelated
// .env value into what is supposed to be a pure "no env var set" case.
//
// This has nothing to do with the rate-limit config logic itself (RATE_LIMIT_IP_MAX
// still correctly overrides the legacy RATE_LIMIT_MAX, and the IP-layer default is
// correctly 1500), so we isolate this test from the database module entirely: it
// only needs src/config, never a real database connection.
jest.mock("../../../src/config/database", () => ({
  __esModule: true,
  default: {},
}));

type Config = typeof import("../../../src/config").default;

function loadConfig(env: Record<string, string | undefined>): Config {
  const previous: Record<string, string | undefined> = {};

  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  try {
    let loaded!: Config;
    jest.isolateModules(() => {
      loaded = require("../../../src/config").default;
    });
    return loaded;
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const clean = {
  RATE_LIMIT_ENABLED: undefined,
  RATE_LIMIT_IP_MAX: undefined,
  RATE_LIMIT_MAX: undefined,
  RATE_LIMIT_ON_REDIS_ERROR: undefined,
  REDIS_URL: undefined,
};

describe("rate limit configuration", () => {
  it("has safe defaults: generous IP layer, strict accounts, limits off in tests", () => {
    const { rateLimit, redis } = loadConfig(clean);

    expect(rateLimit.enabled).toBe(false); // NODE_ENV=test
    expect(rateLimit.max).toBe(1500);
    expect(rateLimit.userMax).toBe(1000);
    expect(rateLimit.clinicMax).toBe(6000);
    expect(rateLimit.login).toMatchObject({ accountMax: 10, ipMax: 100 });
    expect(rateLimit.refresh).toMatchObject({ accountMax: 30, ipMax: 300 });
    expect(rateLimit.onRedisError).toBe("memory");
    expect(redis.url).toBe("");
  });

  it("is on by default outside the test environment", () => {
    expect(loadConfig({ ...clean, NODE_ENV: "production" }).rateLimit.enabled).toBe(true);
  });

  it("can be switched on and off explicitly", () => {
    expect(loadConfig({ ...clean, RATE_LIMIT_ENABLED: "true" }).rateLimit.enabled).toBe(true);
    expect(
      loadConfig({ ...clean, NODE_ENV: "production", RATE_LIMIT_ENABLED: "false" }).rateLimit.enabled
    ).toBe(false);
  });

  it("still honours the old RATE_LIMIT_MAX name for the IP layer", () => {
    expect(loadConfig({ ...clean, RATE_LIMIT_MAX: "250" }).rateLimit.max).toBe(250);
  });

  it("prefers RATE_LIMIT_IP_MAX over the old name", () => {
    expect(
      loadConfig({ ...clean, RATE_LIMIT_MAX: "250", RATE_LIMIT_IP_MAX: "400" }).rateLimit.max
    ).toBe(400);
  });

  it("reads every policy from its own variable", () => {
    const { rateLimit, redis } = loadConfig({
      ...clean,
      RATE_LIMIT_LOGIN_ACCOUNT_MAX: "7",
      RATE_LIMIT_LOGIN_IP_MAX: "70",
      RATE_LIMIT_REFRESH_ACCOUNT_MAX: "9",
      RATE_LIMIT_REFRESH_IP_MAX: "90",
      RATE_LIMIT_USER_MAX: "11",
      RATE_LIMIT_CLINIC_MAX: "22",
      RATE_LIMIT_ON_REDIS_ERROR: "allow",
      REDIS_URL: "redis://cache:6379/2",
    });

    expect(rateLimit.login).toMatchObject({ accountMax: 7, ipMax: 70 });
    expect(rateLimit.refresh).toMatchObject({ accountMax: 9, ipMax: 90 });
    expect(rateLimit.userMax).toBe(11);
    expect(rateLimit.clinicMax).toBe(22);
    expect(rateLimit.onRedisError).toBe("allow");
    expect(redis.url).toBe("redis://cache:6379/2");
  });

  it("refuses invalid values at startup instead of silently ignoring them", () => {
    expect(() => loadConfig({ ...clean, RATE_LIMIT_USER_MAX: "lots" })).toThrow(/RATE_LIMIT_USER_MAX/);
    expect(() => loadConfig({ ...clean, RATE_LIMIT_ENABLED: "maybe" })).toThrow(/RATE_LIMIT_ENABLED/);
    expect(() => loadConfig({ ...clean, RATE_LIMIT_ON_REDIS_ERROR: "deny" })).toThrow(
      /RATE_LIMIT_ON_REDIS_ERROR/
    );
  });
});
