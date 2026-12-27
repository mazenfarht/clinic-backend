// Rate limiting against a REAL Redis server: shared counters across backend
// instances, privacy of the keys, and what happens when Redis fails.
//
// Needs a Redis server. Run with, for example:
//   TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test -- rate-limiting.redis
// Without TEST_REDIS_URL this file is skipped. The outage tests also need the
// `redis-server` binary, because they start (and kill) their own server.

import request from "supertest";
import Redis from "ioredis";
import { spawn, execFileSync, type ChildProcess } from "child_process";
import { randomUUID } from "crypto";
import { defineCoreRateLimitSuite } from "../helpers/rateLimitScenarios";
import { limitsOn, loadApp, type TestApp } from "../helpers/rateLimitApp";
import {
  createClinic,
  createClinicSettings,
  createUser,
  deleteClinicCascade,
  signAccessToken,
  DEFAULT_PASSWORD,
} from "../helpers/factories";

const REDIS_URL = process.env.TEST_REDIS_URL;
const API = "/api/v1";
const uniq = () => randomUUID().slice(0, 8);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const hasRedisServerBinary = (() => {
  try {
    execFileSync("redis-server", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const describeWithRedis = REDIS_URL ? describe : describe.skip;
const describeWithRedisServer =
  REDIS_URL && hasRedisServerBinary ? describe : describe.skip;

const prefix = `rltest-${uniq()}:`;

describeWithRedis("rate limiting with Redis", () => {
  const redisEnv = { REDIS_URL: REDIS_URL ?? "", REDIS_KEY_PREFIX: prefix };
  let inspector: Redis;

  beforeAll(() => {
    inspector = new Redis(REDIS_URL as string);
  });

  afterAll(async () => {
    const keys = await inspector.keys(`${prefix}*`);
    if (keys.length) await inspector.del(...keys);
    await inspector.quit();
  });

  defineCoreRateLimitSuite("redis store", redisEnv);

  describe("shared between backend instances", () => {
    let a: TestApp;
    let b: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      const env = limitsOn({
        ...redisEnv,
        RATE_LIMIT_LOGIN_ACCOUNT_MAX: "3",
        RATE_LIMIT_USER_MAX: "4",
        RATE_LIMIT_CLINIC_MAX: "100",
      });
      a = loadApp(env);
      b = loadApp(env);
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
      await createClinicSettings(clinicId);
    });
    afterAll(async () => {
      await a.close();
      await b.close();
      await deleteClinicCascade(clinicId);
    });

    it("failed logins are counted across instances", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");
      const attempt = (t: TestApp) =>
        request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email: u.email, password: "guess-Password1!" });

      expect((await attempt(a)).status).toBe(401);
      expect((await attempt(b)).status).toBe(401);
      expect((await attempt(a)).status).toBe(401);
      // the 4th attempt reaches instance B, which has never seen the other three
      expect((await attempt(b)).status).toBe(429);
      expect((await attempt(a)).status).toBe(429);
    });

    it("per-user limits are shared across instances", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");
      const me = (t: TestApp) =>
        request(t.app).get(`${API}/auth/me`).set("Authorization", `Bearer ${signAccessToken(u)}`);

      const statuses = [
        (await me(a)).status,
        (await me(b)).status,
        (await me(a)).status,
        (await me(b)).status,
        (await me(a)).status,
      ];

      expect(statuses).toEqual([200, 200, 200, 200, 429]);
    });
  });

  describe("what is stored in Redis", () => {
    let t: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      t = loadApp(limitsOn({ ...redisEnv, RATE_LIMIT_LOGIN_ACCOUNT_MAX: "5" }));
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicId);
    });

    it("keys contain no email address and expire with the window", async () => {
      const email = `Secret.Person.${uniq()}@Example.com`;

      await request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email, password: "guess-Password1!" });

      const keys = await inspector.keys(`${prefix}rl:login-account:*`);
      const mine = keys.filter((k) => !k.toLowerCase().includes("secret"));

      expect(keys.length).toBeGreaterThan(0);
      expect(mine).toHaveLength(keys.length);
      expect(keys.some((k) => k.includes("@"))).toBe(false);

      const ttl = await inspector.pttl(keys[0]);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
    });
  });
});

// ─── Redis failures ──────────────────────────────────────────────────────────

describeWithRedisServer("when Redis fails", () => {
  const PORT = 6391;
  const URL = `redis://127.0.0.1:${PORT}`;
  const failPrefix = `rlfail-${uniq()}:`;
  let server: ChildProcess | null = null;
  let clinicId: string;
  let clinicSlug: string;

  const startRedis = async () => {
    server = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], {
      stdio: "ignore",
    });
    // wait until it accepts connections
    for (let i = 0; i < 50; i++) {
      const probe = new Redis(URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null, // never keep retrying in the background
      });

      try {
        await probe.connect();
        await probe.quit();
        return;
      } catch {
        probe.disconnect();
        await sleep(100);
      }
    }
    throw new Error("test redis-server did not start");
  };

  const stopRedis = async () => {
    if (!server) return;
    server.kill("SIGKILL");
    server = null;
    await sleep(300);
  };

  beforeAll(async () => {
    ({ id: clinicId, slug: clinicSlug } = await createClinic());
  });
  afterAll(async () => {
    await stopRedis();
    await deleteClinicCascade(clinicId);
  });

  const failureEnv = (extra: Record<string, string> = {}) =>
    limitsOn({
      REDIS_URL: URL,
      REDIS_KEY_PREFIX: failPrefix,
      REDIS_CONNECT_TIMEOUT_MS: "500",
      REDIS_COMMAND_TIMEOUT_MS: "500",
      RATE_LIMIT_LOGIN_ACCOUNT_MAX: "3",
      ...extra,
    });

  it("keeps users signing in, keeps limiting brute force, and recovers", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    await startRedis();
    const t = loadApp(failureEnv());
    const inspector = new Redis(URL);

    try {
      const colleague = await createUser(clinicId, "RECEPTIONIST");
      const victim = await createUser(clinicId, "RECEPTIONIST");
      const login = (email: string, password: string) =>
        request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email, password });

      // 1. healthy: counters are in Redis
      expect((await login(victim.email, "guess-Password1!")).status).toBe(401);
      expect((await inspector.keys(`${failPrefix}rl:login-account:*`)).length).toBe(1);

      // 2. Redis dies: legitimate users are NOT blocked, nothing returns 5xx
      await inspector.quit();
      await stopRedis();

      const started = Date.now();
      const ok = await login(colleague.email, DEFAULT_PASSWORD);
      expect(ok.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(3000);

      // 3. brute force is still limited, by this instance's own counters
      const guess = (n: number) => login(`brute-${uniq()}-${n}@example.com`, "guess-Password1!");
      const target = `brute-force-${uniq()}@example.com`;
      const statuses = [];
      for (let i = 0; i < 5; i++) statuses.push((await login(target, "guess-Password1!")).status);
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
      expect((await guess(1)).status).toBe(401);

      // 4. Redis comes back: shared counters resume without a restart
      await startRedis();
      await sleep(2600); // retry cool-down + reconnect
      const probe = new Redis(URL);
      const fresh = `after-recovery-${uniq()}@example.com`;
      await login(fresh, "guess-Password1!");
      await login(fresh, "guess-Password1!");
      expect((await probe.keys(`${failPrefix}rl:login-account:*`)).length).toBeGreaterThanOrEqual(1);
      await probe.quit();
    } finally {
      await t.close();
      process.off("unhandledRejection", onUnhandled);
    }

    expect(unhandled).toEqual([]);
  });

  it("mode 'allow' stops limiting while Redis is down instead of using local counters", async () => {
    await stopRedis();
    const t = loadApp(failureEnv({ RATE_LIMIT_ON_REDIS_ERROR: "allow" }));

    try {
      const email = `allow-${uniq()}@example.com`;
      const statuses = [];
      for (let i = 0; i < 6; i++) {
        statuses.push(
          (await request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email, password: "guess-Password1!" })).status
        );
      }

      expect(statuses).toEqual([401, 401, 401, 401, 401, 401]);
    } finally {
      await t.close();
    }
  });

  it("starts and serves normally when Redis was never reachable", async () => {
    await stopRedis();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const t = loadApp(failureEnv());

    try {
      const u = await createUser(clinicId, "RECEPTIONIST");
      expect(
        (await request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email: u.email, password: DEFAULT_PASSWORD })).status
      ).toBe(200);
      expect((await request(t.app).get(`${API}/health`)).status).toBe(200);
      await sleep(300);
    } finally {
      await t.close();
      process.off("unhandledRejection", onUnhandled);
    }

    expect(unhandled).toEqual([]);
  });
});
