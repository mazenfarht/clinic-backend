// Phase 2: multi-clinic authentication and tenant resolution

import request from "supertest";
import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";
import app from "../helpers/app";
import prisma from "../helpers/prisma";
import config from "../../src/config";
import {
  createClinic,
  createUser,
  createPlatformAdmin,
  deleteClinicCascade,
  deletePlatformAdmin,
  signAccessToken,
  signAdminToken,
  authHeader,
  TestClinic,
  TestUser,
  TestPlatformAdmin,
} from "../helpers/factories";

const API = "/api/v1";
const uniq = () => randomUUID().slice(0, 8);
const PASSWORD_A = "Clinic-A-Passw0rd!";
const PASSWORD_B = "Clinic-B-Passw0rd!";

const login = (body: object) => request(app).post(`${API}/auth/login`).send(body);
const claims = (token: string) => jwt.decode(token) as Record<string, unknown>;

describe("Multi-clinic authentication", () => {
  const sharedEmail = `shared-${uniq()}@example.com`;
  const clinicIds: string[] = [];
  let admin: TestPlatformAdmin;
  let adminToken: string;
  let a: TestClinic;
  let b: TestClinic;
  let userA: TestUser;
  let userB: TestUser;
  let clinicAdmin: TestUser;

  const credentialsA = () => ({
    clinicSlug: a.slug,
    email: sharedEmail,
    password: PASSWORD_A,
  });

  beforeAll(async () => {
    a = await createClinic();
    b = await createClinic();
    clinicIds.push(a.id, b.id);
    userA = await createUser(a.id, "RECEPTIONIST", {
      email: sharedEmail,
      password: PASSWORD_A,
    });
    userB = await createUser(b.id, "RECEPTIONIST", {
      email: sharedEmail,
      password: PASSWORD_B,
    });
    clinicAdmin = await createUser(a.id, "DOCTOR", { isClinicAdmin: true });
    admin = await createPlatformAdmin();
    adminToken = signAdminToken(admin.id);
  });

  afterAll(async () => {
    for (const id of clinicIds) await deleteClinicCascade(id);
    await deletePlatformAdmin(admin.id);
  });

  describe("login", () => {
    it("succeeds with slug, email and password", async () => {
      const res = await login(credentialsA());

      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ id: userA.id, clinicId: a.id });
      expect(claims(res.body.data.tokens.accessToken).clinicId).toBe(a.id);
    });

    it("picks the account by clinic when the email exists in two", async () => {
      const res = await login({
        clinicSlug: b.slug,
        email: sharedEmail,
        password: PASSWORD_B,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ id: userB.id, clinicId: b.id });
    });

    it("works when both clinics' accounts have the same password", async () => {
      const email = `same-${uniq()}@example.com`;
      const inA = await createUser(a.id, "RECEPTIONIST", { email });
      const inB = await createUser(b.id, "RECEPTIONIST", { email });

      for (const [clinic, user] of [[a, inA], [b, inB]] as const) {
        const res = await login({
          clinicSlug: clinic.slug,
          email,
          password: user.plainPassword,
        });
        expect(res.status).toBe(200);
        expect(res.body.data.user.id).toBe(user.id);
      }
    });

    it("never checks the password of another clinic's account", async () => {
      const res = await login({ ...credentialsA(), password: PASSWORD_B });
      expect(res.status).toBe(401);
    });

    it("answers every failure identically", async () => {
      const suspended = await createClinic({ isActive: false });
      clinicIds.push(suspended.id);
      await createUser(suspended.id, "RECEPTIONIST", {
        email: sharedEmail,
        password: PASSWORD_A,
      });

      const failures = [
        { ...credentialsA(), clinicSlug: "no-such-clinic" },
        { ...credentialsA(), clinicSlug: suspended.slug },
        { ...credentialsA(), password: "Wrong-Passw0rd!" },
        { ...credentialsA(), email: `nobody-${uniq()}@example.com` },
      ];

      for (const body of failures) {
        const res = await login(body);
        expect(res.status).toBe(401);
        expect(res.body).toEqual({
          success: false,
          message: "Invalid email or password",
        });
      }
    });

    it.each([
      ["uppercase email", (e: string) => e.toUpperCase()],
      ["surrounding spaces", (e: string) => `   ${e}  `],
    ])("accepts an email with %s", async (_label, variant) => {
      const res = await login({ ...credentialsA(), email: variant(sharedEmail) });

      expect(res.status).toBe(200);
      expect(res.body.data.user.id).toBe(userA.id);
    });

    it("requires a clinic slug", async () => {
      const res = await login({ email: sharedEmail, password: PASSWORD_A });
      expect(res.status).toBe(400);
    });
  });

  describe("clinic identity cannot be manipulated", () => {
    it("ignores clinicId in the login body, query and headers", async () => {
      const res = await request(app)
        .post(`${API}/auth/login?clinicId=${b.id}&clinicSlug=${b.slug}`)
        .set("X-Clinic-Id", b.id)
        .set("X-Clinic-Slug", b.slug)
        .send({ ...credentialsA(), clinicId: b.id });

      expect(res.status).toBe(200);
      expect(res.body.data.user).toMatchObject({ id: userA.id, clinicId: a.id });
      expect(claims(res.body.data.tokens.accessToken).clinicId).toBe(a.id);
    });

    it("does not accept the slug from the query or a header", async () => {
      const res = await request(app)
        .post(`${API}/auth/login?clinicSlug=${a.slug}`)
        .set("X-Clinic-Slug", a.slug)
        .send({ email: sharedEmail, password: PASSWORD_A });

      expect(res.status).toBe(400);
    });

    it("scopes authenticated requests to the user's stored clinic", async () => {
      const res = await request(app)
        .get(`${API}/users?clinicId=${b.id}`)
        .set("X-Clinic-Id", b.id)
        .set(authHeader(signAccessToken(clinicAdmin)));

      expect(res.status).toBe(200);
      const ids = res.body.data.map((u: { clinicId: string }) => u.clinicId);
      expect(new Set(ids)).toEqual(new Set([a.id]));
    });

    it("creates users in the admin's clinic, not the one in the request", async () => {
      const res = await request(app)
        .post(`${API}/users/receptionist?clinicId=${b.id}`)
        .set("X-Clinic-Id", b.id)
        .set(authHeader(signAccessToken(clinicAdmin)))
        .send({
          email: `scoped-${uniq()}@example.com`,
          password: PASSWORD_A,
          fullName: "Scoped User",
          clinicId: b.id,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.clinicId).toBe(a.id);
    });

    it("overrides a signed clinicId claim with the stored clinic", async () => {
      const token = signAccessToken({ ...clinicAdmin, clinicId: b.id });
      const res = await request(app).get(`${API}/users`).set(authHeader(token));

      expect(res.status).toBe(200);
      const ids = res.body.data.map((u: { clinicId: string }) => u.clinicId);
      expect(new Set(ids)).toEqual(new Set([a.id]));
    });

    it("rejects a token whose claims were altered", async () => {
      const [header, , signature] = signAccessToken(userA).split(".");
      const forged = Buffer.from(
        JSON.stringify({ sub: userB.id, clinicId: b.id, type: "access", tv: 0 })
      ).toString("base64url");

      const res = await request(app)
        .get(`${API}/auth/me`)
        .set(authHeader(`${header}.${forged}.${signature}`));

      expect(res.status).toBe(401);
    });
  });

  describe("refresh tokens", () => {
    it("rotates, keeps the clinic, and rejects the old token", async () => {
      const first = (await login(credentialsA())).body.data.tokens;
      const refresh = (refreshToken: string) =>
        request(app)
          .post(`${API}/auth/refresh?clinicId=${b.id}`)
          .set("X-Clinic-Id", b.id)
          .send({ refreshToken, clinicId: b.id });

      const second = await refresh(first.refreshToken);
      expect(second.status).toBe(200);
      expect(second.body.data.refreshToken).not.toBe(first.refreshToken);
      expect(claims(second.body.data.accessToken).clinicId).toBe(a.id);
      expect(claims(second.body.data.refreshToken).clinicId).toBe(a.id);

      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(second.body.data.refreshToken)).status).toBe(200);
    });

    it("is not interchangeable with an access token", async () => {
      const { accessToken, refreshToken } = (await login(credentialsA())).body
        .data.tokens;

      const asRefresh = await request(app)
        .post(`${API}/auth/refresh`)
        .send({ refreshToken: accessToken });
      const asAccess = await request(app)
        .get(`${API}/auth/me`)
        .set(authHeader(refreshToken));

      expect(asRefresh.status).toBe(401);
      expect(asAccess.status).toBe(401);
      expect(config.jwt.secret).not.toBe(config.jwt.refreshSecret);
    });
  });

  describe("normalized emails when creating users", () => {
    const createReceptionist = (email: string, by: TestUser) =>
      request(app)
        .post(`${API}/users/receptionist`)
        .set(authHeader(signAccessToken(by)))
        .send({ email, password: PASSWORD_A, fullName: "New Staff" });

    it("stores them normalized and refuses duplicates in the clinic", async () => {
      const email = `staff-${uniq()}@example.com`;

      const first = await createReceptionist(`  ${email.toUpperCase()} `, clinicAdmin);
      expect(first.status).toBe(201);
      expect(first.body.data.email).toBe(email);

      expect((await createReceptionist(email, clinicAdmin)).status).toBe(409);
      expect(
        (await createReceptionist(` ${email.toUpperCase()}`, clinicAdmin)).status
      ).toBe(409);
    });

    it("allows the same email in another clinic", async () => {
      const email = `both-${uniq()}@example.com`;
      const adminB = await createUser(b.id, "DOCTOR", { isClinicAdmin: true });

      expect((await createReceptionist(email, clinicAdmin)).status).toBe(201);
      expect((await createReceptionist(email.toUpperCase(), adminB)).status).toBe(201);
    });

    it("is enforced by the database too", async () => {
      await expect(
        createUser(a.id, "RECEPTIONIST", {
          email: ` ${sharedEmail.toUpperCase()} `,
        })
      ).rejects.toMatchObject({ code: "P2002" });
    });
  });

  describe("clinic slugs", () => {
    const createViaApi = async (name: string) => {
      const res = await request(app)
        .post(`${API}/admin/clinics`)
        .set(authHeader(adminToken))
        .send({
          clinic: { name, slug: "chosen-by-client" },
          doctor: {
            fullName: "Dr. Slug",
            email: ` Slug-${uniq()}@Example.com `,
            specialty: "GP",
          },
        });
      expect(res.status).toBe(201);
      clinicIds.push(res.body.data.clinic.id);
      return res.body.data;
    };

    it("derives a unique slug from the name, and it works for login", async () => {
      const u = uniq();
      const first = await createViaApi(`Al Nour ${u}`);
      const second = await createViaApi(`Al-Nour ${u}`);

      expect(first.clinic.slug).toBe(`al-nour-${u}`);
      expect(second.clinic.slug).toBe(`al-nour-${u}-2`);

      const res = await login({
        clinicSlug: first.clinic.slug,
        email: first.credentials.email,
        password: first.credentials.temporaryPassword,
      });
      expect(res.status).toBe(200);
    });

    it("falls back to a generated slug for a name without latin letters", async () => {
      const { clinic } = await createViaApi("عيادة النور");
      expect(clinic.slug).toMatch(/^clinic-[0-9a-f]{8}$/);
    });
  });

  describe("business rules are unchanged", () => {
    const doctorBody = () => ({
      fullName: "Dr. New",
      email: `new-${uniq()}@example.com`,
      specialty: "GP",
    });

    it("lets the platform admin add doctors", async () => {
      const res = await request(app)
        .post(`${API}/admin/clinics/${a.id}/doctors`)
        .set(authHeader(adminToken))
        .send(doctorBody());

      expect(res.status).toBe(201);
    });

    it("does not let a clinic admin create doctors", async () => {
      const auth = authHeader(signAccessToken(clinicAdmin));

      const viaClinic = await request(app)
        .post(`${API}/doctors`)
        .set(auth)
        .send({ ...doctorBody(), password: PASSWORD_A });
      const viaAdmin = await request(app)
        .post(`${API}/admin/clinics/${a.id}/doctors`)
        .set(auth)
        .send(doctorBody());

      expect(viaClinic.status).toBe(404);
      expect(viaAdmin.status).toBe(401);
    });

    it("does not let a clinic admin change another user's password", async () => {
      const before = await prisma.user.findUniqueOrThrow({
        where: { id: userA.id },
      });

      const res = await request(app)
        .post(`${API}/admin/clinics/${a.id}/users/${userA.id}/reset-password`)
        .set(authHeader(signAccessToken(clinicAdmin)));

      expect(res.status).toBe(401);
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: userA.id },
      });
      expect(after.passwordHash).toBe(before.passwordHash);
    });
  });
});
