// Database-level tenant isolation, against a real PostgreSQL with the real
// policies and constraints. Queries here deliberately carry NO clinicId filter:
// whatever keeps the clinics apart is the database.

import { randomUUID } from "crypto";
import request from "supertest";
import { PrismaClient, type Prisma } from "@prisma/client";
import app from "../helpers/app";
import owner from "../helpers/prisma";
import appDb, { assertDatabaseRoles } from "../../src/config/database";
import {
  runAsPlatform,
  runWithClinic,
  runWithLoginSlug,
  runWithUserIdentity,
} from "../../src/config/tenant-context";
import {
  authHeader,
  createAppointment,
  createClinic,
  createClinicSettings,
  createPatient,
  createPlatformAdmin,
  createUser,
  createVisit,
  deletePlatformAdmin,
  signAccessToken,
  signAdminToken,
  todayDateOnly,
} from "../helpers/factories";

type Tx = Prisma.TransactionClient;

// Plain clients for the two restricted roles: no application wrapper involved.
const tenantRaw = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const platformRaw = new PrismaClient({
  datasourceUrl: process.env.PLATFORM_DATABASE_URL,
});
// A pool of exactly one connection, so every transaction reuses it.
const onePool = new PrismaClient({
  datasourceUrl: `${process.env.DATABASE_URL}&connection_limit=1`,
});

function asClinic<T>(
  clinicId: string,
  fn: (tx: Tx) => Promise<T>,
  client: PrismaClient = tenantRaw
): Promise<T> {
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.clinic_id', ${clinicId}, true)`;
    return fn(tx);
  });
}

const MODELS = [
  "clinic",
  "clinicSettings",
  "user",
  "doctor",
  "patient",
  "appointment",
  "visit",
  "queueEntry",
  "refreshToken",
] as const;
type Model = (typeof MODELS)[number];

async function seedClinic() {
  const clinic = await createClinic();
  const settings = await createClinicSettings(clinic.id);
  const user = await createUser(clinic.id, "DOCTOR", { isClinicAdmin: true });
  const patient = await createPatient(clinic.id, user.id);
  const appointment = await createAppointment(clinic.id, patient.id, user.id, {
    doctorId: user.doctorId,
  });
  const visit = await createVisit(clinic.id, patient.id, user.id, {
    doctorId: user.doctorId,
  });
  const queueEntry = await owner.queueEntry.create({
    data: {
      clinicId: clinic.id,
      doctorId: user.doctorId,
      visitId: visit.id,
      queueDate: todayDateOnly(),
      queueNumber: 1,
    },
  });
  const refreshToken = await owner.refreshToken.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });

  const ids: Record<Model, string> = {
    clinic: clinic.id,
    clinicSettings: settings.id,
    user: user.id,
    doctor: user.doctorId!,
    patient: patient.id,
    appointment: appointment.id,
    visit: visit.id,
    queueEntry: queueEntry.id,
    refreshToken: refreshToken.id,
  };
  return { clinic, user, patient, appointment, visit, queueEntry, ids };
}

async function removeClinic(clinicId: string) {
  const where = { clinicId };
  await owner.queueEntry.deleteMany({ where });
  await owner.appointment.deleteMany({ where });
  await owner.visit.deleteMany({ where });
  await owner.patient.deleteMany({ where });
  await owner.clinic.delete({ where: { id: clinicId } });
}

let A: Awaited<ReturnType<typeof seedClinic>>;
let B: Awaited<ReturnType<typeof seedClinic>>;

beforeAll(async () => {
  A = await seedClinic();
  B = await seedClinic();
});

afterAll(async () => {
  await removeClinic(A.clinic.id);
  await removeClinic(B.clinic.id);
  await Promise.all(
    [tenantRaw, platformRaw, onePool].map((c) => c.$disconnect())
  );
});

const delegate = (tx: unknown, model: Model) => (tx as any)[model];
const visibleIds = async (tx: unknown, model: Model): Promise<string[]> =>
  (await delegate(tx, model).findMany({ select: { id: true } })).map(
    (r: { id: string }) => r.id
  );

// ---------------------------------------------------------------------------
describe("database role setup", () => {
  it("accepts the configured restricted roles", async () => {
    await expect(assertDatabaseRoles()).resolves.toBeUndefined();
  });

  it("has RLS enabled and forced on every tenant table", async () => {
    const rows = await owner.$queryRaw<{ relname: string }[]>`
      SELECT c.relname::text FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
      ORDER BY 1
    `;
    // A new table must be added to the policies or, deliberately, to this list.
    expect(rows.map((r) => r.relname)).toEqual([
      "_prisma_migrations",
      "platform_admins",
    ]);
  });
});

// ---------------------------------------------------------------------------
describe("RLS: clinic A against clinic B", () => {
  it.each(MODELS)("reads only its own %s rows", async (model) => {
    const ids = await asClinic(A.clinic.id, (tx) => visibleIds(tx, model));
    expect(ids).toContain(A.ids[model]);
    expect(ids).not.toContain(B.ids[model]);

    const direct = await asClinic(A.clinic.id, (tx) =>
      delegate(tx, model).findUnique({ where: { id: B.ids[model] } })
    );
    expect(direct).toBeNull();
  });

  it.each(MODELS)("cannot update clinic B %s rows", async (model) => {
    const data: Record<Model, object> = {
      clinic: { name: "hijacked" },
      clinicSettings: { maxPatientsPerDay: 1 },
      user: { fullName: "hijacked" },
      doctor: { specialty: "hijacked" },
      patient: { fullName: "hijacked" },
      appointment: { notes: "hijacked" },
      visit: { notes: "hijacked" },
      queueEntry: { reservedFor: "hijacked" },
      refreshToken: { revokedAt: new Date() },
    };
    const result = await asClinic(A.clinic.id, (tx) =>
      delegate(tx, model).updateMany({
        where: { id: B.ids[model] },
        data: data[model],
      })
    );
    expect(result).toEqual({ count: 0 });
  });

  it.each(MODELS.filter((m) => m !== "clinic"))(
    "cannot delete clinic B %s rows",
    async (model) => {
      const result = await asClinic(A.clinic.id, (tx) =>
        delegate(tx, model).deleteMany({ where: { id: B.ids[model] } })
      );
      expect(result).toEqual({ count: 0 });
      expect(
        await delegate(owner, model).findUnique({
          where: { id: B.ids[model] },
        })
      ).not.toBeNull();
    }
  );

  const foreignInserts: [string, (tx: Tx) => Promise<unknown>][] = [
    [
      "clinic_settings",
      (tx) =>
        tx.clinicSettings.create({ data: { clinicId: B.clinic.id } }),
    ],
    [
      "users",
      (tx) =>
        tx.user.create({
          data: {
            clinicId: B.clinic.id,
            email: `${randomUUID()}@example.com`,
            passwordHash: "x",
            fullName: "x",
          },
        }),
    ],
    [
      "doctors",
      (tx) =>
        tx.doctor.create({
          data: { clinicId: B.clinic.id, userId: B.user.id, specialty: "x" },
        }),
    ],
    [
      "patients",
      (tx) =>
        tx.patient.create({
          data: {
            clinicId: B.clinic.id,
            mrn: randomUUID(),
            phone: randomUUID(),
            fullName: "x",
            dateOfBirth: new Date("1990-01-01"),
            gender: "OTHER",
          },
        }),
    ],
    [
      "appointments",
      (tx) =>
        tx.appointment.create({
          data: {
            clinicId: B.clinic.id,
            patientId: B.patient.id,
            appointmentDate: todayDateOnly(),
            appointmentTime: todayDateOnly(),
          },
        }),
    ],
    [
      "visits",
      (tx) =>
        tx.visit.create({
          data: {
            clinicId: B.clinic.id,
            patientId: B.patient.id,
            visitDate: new Date("2001-01-01"),
          },
        }),
    ],
    [
      "queue_entries",
      (tx) =>
        tx.queueEntry.create({
          data: {
            clinicId: B.clinic.id,
            queueDate: todayDateOnly(),
            queueNumber: 99,
          },
        }),
    ],
    [
      "refresh_tokens",
      (tx) =>
        tx.refreshToken.create({
          data: { userId: B.user.id, expiresAt: new Date() },
        }),
    ],
  ];

  it.each(foreignInserts)(
    "cannot insert into %s for clinic B",
    async (_table, insert) => {
      await expect(asClinic(A.clinic.id, insert)).rejects.toThrow(
        /row-level security/
      );
    }
  );

  it("cannot move its own row into clinic B", async () => {
    await expect(
      asClinic(A.clinic.id, (tx) =>
        tx.patient.update({
          where: { id: A.patient.id },
          data: { clinicId: B.clinic.id, createdById: null, updatedById: null },
        })
      )
    ).rejects.toThrow(/row-level security/);
  });
});

// ---------------------------------------------------------------------------
describe("missing tenant context", () => {
  it.each(MODELS)("shows no %s rows", async (model) => {
    expect(await visibleIds(tenantRaw, model)).toEqual([]);
  });

  it("rejects writes", async () => {
    await expect(
      tenantRaw.patient.create({
        data: {
          clinicId: A.clinic.id,
          mrn: randomUUID(),
          phone: randomUUID(),
          fullName: "x",
          dateOfBirth: new Date("1990-01-01"),
          gender: "OTHER",
        },
      })
    ).rejects.toThrow(/row-level security/);
  });

  it("is refused by the application layer before reaching the database", () => {
    expect(() => appDb.patient.findMany()).toThrow(/tenant context/);
    expect(() => appDb.$transaction([])).toThrow(/tenant context/);
    expect(() => runWithClinic("", () => 1)).toThrow(/tenant context/);
  });
});

// ---------------------------------------------------------------------------
describe("pooled connections and concurrency", () => {
  const state = () =>
    onePool.$queryRaw<{ pid: number; clinic: string | null }[]>`
      SELECT pg_backend_pid() AS pid,
             current_setting('app.clinic_id', true) AS clinic
    `;

  it("leaves nothing behind on the connection after commit or rollback", async () => {
    const [before] = await state();

    await asClinic(A.clinic.id, (tx) => tx.patient.findMany(), onePool);
    expect((await state())[0]).toEqual({ pid: before.pid, clinic: "" });
    expect(await onePool.patient.findMany()).toEqual([]);

    await expect(
      asClinic(
        A.clinic.id,
        async () => {
          throw new Error("boom");
        },
        onePool
      )
    ).rejects.toThrow("boom");
    expect((await state())[0].clinic).toBe("");

    const next = await asClinic(
      B.clinic.id,
      (tx) => tx.patient.findMany(),
      onePool
    );
    expect(next.map((p) => p.id)).toEqual([B.patient.id]);
  });

  it("keeps concurrent scopes apart through the application client", async () => {
    await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const own = i % 2 ? A : B;
        return runWithClinic(own.clinic.id, async () => {
          const single = await appDb.patient.findMany();
          const [batched] = await appDb.$transaction([
            appDb.patient.findMany(),
          ]);
          const interactive = await appDb.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_sleep(0.005)`;
            // the global client joins the same transaction
            return [
              ...(await tx.patient.findMany()),
              ...(await appDb.patient.findMany()),
            ];
          });
          const all = [...single, ...batched, ...interactive];
          expect(all).toHaveLength(4);
          expect(all.every((p) => p.clinicId === own.clinic.id)).toBe(true);
        });
      })
    );
  });

  it("keeps concurrent HTTP requests apart", async () => {
    await Promise.all(
      Array.from({ length: 30 }, async (_, i) => {
        const own = i % 2 ? A : B;
        const res = await request(app)
          .get("/api/v1/patients")
          .set(authHeader(signAccessToken(own.user)));
        expect(res.status).toBe(200);
        expect(res.body.data.map((p: { id: string }) => p.id)).toEqual([
          own.patient.id,
        ]);
      })
    );
  });
});

// ---------------------------------------------------------------------------
describe("narrow pre-authentication scopes", () => {
  it("login slug reveals exactly one clinic and nothing else", async () => {
    await runWithLoginSlug(A.clinic.slug, async () => {
      expect((await appDb.clinic.findMany()).map((c) => c.id)).toEqual([
        A.clinic.id,
      ]);
      expect(await appDb.user.findMany()).toEqual([]);
      expect(await appDb.patient.findMany()).toEqual([]);
    });
  });

  it("token identity reveals exactly one user row and allows no change", async () => {
    await runWithUserIdentity(A.user.id, async () => {
      expect((await appDb.user.findMany()).map((u) => u.id)).toEqual([
        A.user.id,
      ]);
      expect(await appDb.patient.findMany()).toEqual([]);
      expect(
        await appDb.user.updateMany({ data: { fullName: "hijacked" } })
      ).toEqual({ count: 0 });
    });
  });
});

// ---------------------------------------------------------------------------
describe("privilege boundaries", () => {
  it.each([
    "SET ROLE clinic_rls_platform",
    "ALTER TABLE patients DISABLE ROW LEVEL SECURITY",
    "TRUNCATE patients CASCADE",
    "SELECT * FROM platform_admins",
    `UPDATE clinics SET "isActive" = false`,
    "DELETE FROM clinics",
  ])("the clinic role cannot run: %s", async (statement) => {
    await expect(
      asClinic(A.clinic.id, (tx) => tx.$executeRawUnsafe(statement))
    ).rejects.toThrow(/permission denied|must be owner/);
  });

  it("row_security = off raises instead of bypassing", async () => {
    await expect(
      asClinic(A.clinic.id, async (tx) => {
        await tx.$executeRaw`SET LOCAL row_security = off`;
        return tx.patient.findMany();
      })
    ).rejects.toThrow(/row-level security/);
  });

  it("the platform role reads across clinics but cannot write clinical rows", async () => {
    const ids = (await platformRaw.patient.findMany()).map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([A.patient.id, B.patient.id]));
    await expect(
      platformRaw.patient.updateMany({ data: { notes: "x" } })
    ).rejects.toThrow(/permission denied/);
  });

  it("runAsPlatform is the only cross-clinic path in the application", async () => {
    const clinics = await runAsPlatform("test", async () =>
      appDb.clinic.findMany({
        where: { id: { in: [A.clinic.id, B.clinic.id] } },
      })
    );
    expect(clinics).toHaveLength(2);
  });

  it("platform admins keep cross-clinic administration over HTTP", async () => {
    const admin = await createPlatformAdmin();
    const headers = authHeader(signAdminToken(admin.id));
    try {
      for (const own of [A, B]) {
        const res = await request(app)
          .get(`/api/v1/admin/clinics/${own.clinic.id}`)
          .set(headers);
        expect(res.status).toBe(200);
        expect(res.body.data.counts.patients).toBe(1);
      }
      const added = await request(app)
        .post(`/api/v1/admin/clinics/${B.clinic.id}/doctors`)
        .set(headers)
        .send({
          fullName: "Dr. Second",
          email: `${randomUUID()}@example.com`,
          specialty: "Cardiology",
        });
      expect(added.status).toBe(201);
      expect(added.body.data.doctor.clinicId).toBe(B.clinic.id);
    } finally {
      await deletePlatformAdmin(admin.id);
    }
  });

  it("a clinic token or a spoofed admin header gets no platform access", async () => {
    const res = await request(app)
      .get(`/api/v1/admin/clinics/${B.clinic.id}`)
      .set(authHeader(signAccessToken(A.user)))
      .set("x-platform-admin", "true");
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// The owner connection bypasses RLS, so these failures come from the composite
// foreign keys alone.
describe("composite foreign keys", () => {
  const cases: [string, Model, string, Model][] = [
    ["doctor → user", "doctor", "userId", "user"],
    ["patient → creator", "patient", "createdById", "user"],
    ["patient → updater", "patient", "updatedById", "user"],
    ["appointment → patient", "appointment", "patientId", "patient"],
    ["appointment → doctor", "appointment", "doctorId", "doctor"],
    ["appointment → creator", "appointment", "createdById", "user"],
    ["appointment → updater", "appointment", "updatedById", "user"],
    ["appointment → visit", "appointment", "visitId", "visit"],
    ["visit → patient", "visit", "patientId", "patient"],
    ["visit → doctor", "visit", "doctorId", "doctor"],
    ["visit → creator", "visit", "createdById", "user"],
    ["visit → updater", "visit", "updatedById", "user"],
    ["queue entry → visit", "queueEntry", "visitId", "visit"],
    ["queue entry → doctor", "queueEntry", "doctorId", "doctor"],
    ["queue entry → creator", "queueEntry", "createdById", "user"],
    ["queue entry → updater", "queueEntry", "updatedById", "user"],
  ];

  it.each(cases)(
    "rejects a cross-clinic reference: %s",
    async (_name, model, column, target) => {
      // A second foreign clinic whose rows nothing else references, so that a
      // unique index cannot fail before the foreign key is checked.
      const other = await seedClinic();
      const where = { clinicId: other.clinic.id };
      await owner.queueEntry.deleteMany({ where });
      await owner.appointment.deleteMany({ where });
      if (model === "doctor") {
        // The target user must not have a doctor profile yet.
        await owner.visit.deleteMany({ where });
        await owner.doctor.delete({ where: { id: other.ids.doctor } });
      }
      try {
        await expect(
          delegate(owner, model).update({
            where: { id: A.ids[model] },
            data: { [column]: other.ids[target] },
          })
        ).rejects.toMatchObject({ code: "P2003" });
      } finally {
        await removeClinic(other.clinic.id);
      }
    }
  );

  it("ON DELETE SET NULL clears only the reference, never clinicId", async () => {
    const temp = await createUser(A.clinic.id, "RECEPTIONIST");
    const patient = await createPatient(A.clinic.id, temp.id);

    await owner.user.delete({ where: { id: temp.id } });

    const after = await owner.patient.findUniqueOrThrow({
      where: { id: patient.id },
    });
    expect(after).toMatchObject({
      clinicId: A.clinic.id,
      createdById: null,
      updatedById: null,
    });
    await owner.patient.delete({ where: { id: patient.id } });
  });
});
