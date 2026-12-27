// Behaviour every rate-limit store must provide. The same scenarios run against
// the in-memory store and against a real Redis (see the two test files that use
// this).

import request from "supertest";
import { randomUUID } from "crypto";
import {
  createClinic,
  createClinicSettings,
  createUser,
  createPatient,
  deleteClinicCascade,
  signAccessToken,
  DEFAULT_PASSWORD,
} from "./factories";
import { limitsOn, loadApp, type TestApp } from "./rateLimitApp";

const API = "/api/v1";
const uniq = () => randomUUID().slice(0, 8);
const ip = (n: number) => `10.20.${Math.floor(n / 250)}.${(n % 250) + 1}`;

export function defineCoreRateLimitSuite(
  label: string,
  baseEnv: Record<string, string>
) {
  describe(`${label}: login`, () => {
    let t: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      t = loadApp(
        limitsOn({
          ...baseEnv,
          RATE_LIMIT_LOGIN_ACCOUNT_MAX: "3",
          RATE_LIMIT_LOGIN_IP_MAX: "200",
        })
      );
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicId);
    });

    const login = (email: string, password: string, forwardedFor?: string) => {
      const req = request(t.app).post(`${API}/auth/login`);
      if (forwardedFor) req.set("X-Forwarded-For", forwardedFor);
      return req.send({ clinicSlug, email, password });
    };

    it("12 employees behind the same IP can all sign in (the old limit was 10)", async () => {
      const users = [];
      for (let i = 0; i < 12; i++) {
        users.push(await createUser(clinicId, i % 4 === 0 ? "DOCTOR" : "RECEPTIONIST"));
      }

      const statuses = [];
      for (const u of users) {
        statuses.push((await login(u.email, DEFAULT_PASSWORD)).status);
      }

      expect(statuses).toEqual(new Array(12).fill(200));
    });

    it("successful logins never count towards the account limit", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");

      for (let i = 0; i < 6; i++) {
        expect((await login(u.email, DEFAULT_PASSWORD)).status).toBe(200);
      }

      // still has its full allowance of failures
      for (let i = 0; i < 3; i++) {
        expect((await login(u.email, "wrong-Password1!")).status).toBe(401);
      }
      expect((await login(u.email, "wrong-Password1!")).status).toBe(429);
    });

    it("failed attempts lock one account, from any IP, and only that account", async () => {
      const target = await createUser(clinicId, "RECEPTIONIST");
      const colleague = await createUser(clinicId, "RECEPTIONIST");

      // a distributed attack: every guess comes from a different address
      for (let i = 0; i < 3; i++) {
        const r = await login(target.email, "guess-Password1!", ip(100 + i));
        expect(r.status).toBe(401);
      }

      const blocked = await login(target.email, "guess-Password1!", ip(200));
      expect(blocked.status).toBe(429);
      expect(blocked.body.message).toMatch(/failed login attempts for this account/i);
      expect(blocked.headers["retry-after"]).toBeDefined();

      // even the right password is refused while the account is locked
      expect((await login(target.email, DEFAULT_PASSWORD, ip(201))).status).toBe(429);

      // a colleague on the same network is not affected
      expect((await login(colleague.email, DEFAULT_PASSWORD, ip(100))).status).toBe(200);
    });

    it("the account limit ignores case and surrounding spaces in the email", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");
      const variants = [u.email, u.email.toUpperCase(), `  ${u.email}  `];

      for (const email of variants) {
        expect((await login(email, "guess-Password1!")).status).toBeGreaterThanOrEqual(400);
      }

      expect((await login(u.email, "guess-Password1!")).status).toBe(429);
    });

    it("unknown emails are limited the same way, so existence is not revealed", async () => {
      const email = `nobody-${uniq()}@example.com`;
      const statuses = [];

      for (let i = 0; i < 5; i++) statuses.push((await login(email, "guess-Password1!")).status);

      expect(statuses).toEqual([401, 401, 401, 429, 429]);
    });
  });

  describe(`${label}: IP layer`, () => {
    let t: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      t = loadApp(
        limitsOn({
          ...baseEnv,
          RATE_LIMIT_LOGIN_ACCOUNT_MAX: "50",
          RATE_LIMIT_LOGIN_IP_MAX: "5",
          RATE_LIMIT_IP_MAX: "12",
          RATE_LIMIT_PUBLIC_WRITE_MAX: "3",
        })
      );
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicId);
    });

    it("one IP trying many different accounts is stopped by the IP limit", async () => {
      const statuses = [];

      for (let i = 0; i < 7; i++) {
        const r = await request(t.app)
          .post(`${API}/auth/login`)
          .set("X-Forwarded-For", "203.0.113.7")
          .send({ clinicSlug, email: `account-${i}-${uniq()}@example.com`, password: "guess-Password1!" });
        statuses.push(r.status);
      }

      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
      expect(
        (
          await request(t.app)
            .post(`${API}/auth/login`)
            .set("X-Forwarded-For", "203.0.113.8")
            .send({ clinicSlug, email: `other-${uniq()}@example.com`, password: "guess-Password1!" })
        ).status
      ).toBe(401);
    });

    it("the global IP layer still protects every route", async () => {
      const statuses = [];

      for (let i = 0; i < 14; i++) {
        statuses.push(
          (await request(t.app).get(`${API}/health`).set("X-Forwarded-For", "203.0.113.50")).status
        );
      }

      expect(statuses.slice(0, 12).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(12)).toEqual([429, 429]);
    });

    it("public write endpoints keep their own per-IP limit", async () => {
      const statuses = [];

      for (let i = 0; i < 5; i++) {
        const r = await request(t.app)
          .post(`${API}/public/clinics/${clinicId}/patients/lookup`)
          .set("X-Forwarded-For", "203.0.113.90")
          .send({ phone: "+201000000000" });
        statuses.push(r.status);
      }

      expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
      expect(statuses.slice(3)).toEqual([429, 429]);
    });
  });

  describe(`${label}: refresh has its own policy`, () => {
    let t: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      t = loadApp(
        limitsOn({
          ...baseEnv,
          RATE_LIMIT_LOGIN_ACCOUNT_MAX: "2",
          RATE_LIMIT_REFRESH_ACCOUNT_MAX: "5",
        })
      );
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicId);
    });

    const login = (email: string, password: string) =>
      request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email, password });
    const refresh = (refreshToken: string) =>
      request(t.app).post(`${API}/auth/refresh`).send({ refreshToken });

    it("a login lockout does not stop an existing session from refreshing", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");
      const session = await login(u.email, DEFAULT_PASSWORD);
      expect(session.status).toBe(200);

      await login(u.email, "guess-Password1!");
      await login(u.email, "guess-Password1!");
      expect((await login(u.email, "guess-Password1!")).status).toBe(429);

      const r = await refresh(session.body.data.tokens.refreshToken);
      expect(r.status).toBe(200);
    });

    it("refresh is limited per user, rotating tokens, and does not affect others", async () => {
      const a = await createUser(clinicId, "RECEPTIONIST");
      const b = await createUser(clinicId, "RECEPTIONIST");
      let tokenA = (await login(a.email, DEFAULT_PASSWORD)).body.data.tokens.refreshToken;
      let tokenB = (await login(b.email, DEFAULT_PASSWORD)).body.data.tokens.refreshToken;

      const statuses = [];
      for (let i = 0; i < 7; i++) {
        const r = await refresh(tokenA);
        statuses.push(r.status);
        if (r.status === 200) tokenA = r.body.data.refreshToken ?? r.body.data.tokens?.refreshToken;
      }

      expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
      expect((await refresh(tokenB)).status).toBe(200);
    });

    it("forged tokens cannot use up another user's refresh allowance", async () => {
      const victim = await createUser(clinicId, "RECEPTIONIST");
      const real = (await login(victim.email, DEFAULT_PASSWORD)).body.data.tokens.refreshToken;
      const forged = real.split(".").slice(0, 2).join(".") + ".invalidsignature";

      // far more than the per-user allowance of 5
      for (let i = 0; i < 12; i++) {
        expect((await refresh(forged)).status).toBe(401);
      }

      expect((await refresh(real)).status).toBe(200);
    });
  });

  describe(`${label}: refresh no longer shares the old limit of 10`, () => {
    let t: TestApp;
    let clinicId: string;
    let clinicSlug: string;

    beforeAll(async () => {
      t = loadApp(limitsOn({ ...baseEnv }));
      ({ id: clinicId, slug: clinicSlug } = await createClinic());
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicId);
    });

    it("one session can refresh far more than 10 times per window", async () => {
      const u = await createUser(clinicId, "RECEPTIONIST");
      let token = (
        await request(t.app).post(`${API}/auth/login`).send({ clinicSlug, email: u.email, password: DEFAULT_PASSWORD })
      ).body.data.tokens.refreshToken;

      for (let i = 0; i < 15; i++) {
        const r = await request(t.app).post(`${API}/auth/refresh`).send({ refreshToken: token });
        expect(r.status).toBe(200);
        token = r.body.data.refreshToken ?? r.body.data.tokens?.refreshToken;
      }
    });
  });

  describe(`${label}: clinic-aware limits for authenticated requests`, () => {
    let t: TestApp;
    let clinicA: string;
    let clinicB: string;

    beforeAll(async () => {
      t = loadApp(
        limitsOn({
          ...baseEnv,
          RATE_LIMIT_USER_MAX: "4",
          RATE_LIMIT_CLINIC_MAX: "6",
        })
      );
      clinicA = (await createClinic()).id;
      clinicB = (await createClinic()).id;
      await createClinicSettings(clinicA);
    });
    afterAll(async () => {
      await t.close();
      await deleteClinicCascade(clinicA);
      await deleteClinicCascade(clinicB);
    });

    const me = (user: Parameters<typeof signAccessToken>[0], forwardedFor: string) =>
      request(t.app)
        .get(`${API}/auth/me`)
        .set("Authorization", `Bearer ${signAccessToken(user)}`)
        .set("X-Forwarded-For", forwardedFor);

    it("limits each user, then the clinic as a whole, and never another clinic", async () => {
      const u1 = await createUser(clinicA, "RECEPTIONIST");
      const u2 = await createUser(clinicA, "RECEPTIONIST");
      const other = await createUser(clinicB, "RECEPTIONIST");

      // all from the same IP: the limits are per account and clinic, not per IP
      const first = [];
      for (let i = 0; i < 5; i++) first.push(await me(u1, "198.51.100.1"));
      expect(first.slice(0, 4).map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(first[4].status).toBe(429);
      expect(first[4].body.message).toMatch(/this account/i);

      // u1 used 4 of the clinic's 6; the blocked 5th request did not count
      const second = [];
      for (let i = 0; i < 3; i++) second.push(await me(u2, "198.51.100.1"));
      expect(second.map((r) => r.status)).toEqual([200, 200, 429]);
      expect(second[2].body.message).toMatch(/this clinic/i);

      // another clinic is untouched
      expect((await me(other, "198.51.100.1")).status).toBe(200);
    });

    it("counts a request once even when authentication runs twice", async () => {
      // a fresh clinic, so the previous test's use of clinicA does not matter
      const freshClinic = (await createClinic()).id;
      const doctor = await createUser(freshClinic, "DOCTOR");
      const patient = await createPatient(freshClinic, doctor.id);
      const statuses = [];

      // /patients/:id/visits passes through two routers that both authenticate
      for (let i = 0; i < 5; i++) {
        const r = await request(t.app)
          .get(`${API}/patients/${patient.id}/visits`)
          .set("Authorization", `Bearer ${signAccessToken(doctor)}`)
          .set("X-Forwarded-For", "198.51.100.77");
        statuses.push(r.status);
      }

      expect(statuses.slice(0, 4).every((s) => s !== 429)).toBe(true);
      expect(statuses[4]).toBe(429);

      await deleteClinicCascade(freshClinic);
    });
  });
}
