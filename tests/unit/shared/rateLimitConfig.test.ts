// Rate-limit and Redis settings read from the environment.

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
