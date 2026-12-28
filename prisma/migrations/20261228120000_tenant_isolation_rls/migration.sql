-- Phase 3: database-level tenant isolation (composite foreign keys + RLS) ------
-- All or nothing: Prisma sends the file as one multi-statement query, which
-- PostgreSQL runs as a single transaction. No rows are changed or deleted.
-- Requires PostgreSQL 15+ (column list in ON DELETE SET NULL).

-- Fail quickly instead of queueing behind long transactions and blocking traffic.
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF current_setting('server_version_num')::int < 150000 THEN
    RAISE EXCEPTION 'PostgreSQL 15 or newer is required, nothing was changed.';
  END IF;
END $$;

LOCK TABLE "clinics", "clinic_settings", "users", "doctors", "patients", "appointments", "visits", "queue_entries", "refresh_tokens" IN SHARE ROW EXCLUSIVE MODE;

-- 1. Stop if existing data already crosses clinics. Nothing is repaired
--    automatically: run prisma/rls/preflight.sql to see and fix the rows.
DO $$
DECLARE
  problems TEXT;
BEGIN
  SELECT string_agg(format('%s: %s row(s), e.g. %s', relation, n, example), '; ')
  INTO problems
  FROM (
    SELECT relation, count(*) AS n, min(row_id) AS example
    FROM (
    SELECT 'doctors.userId' AS relation, c."id" AS row_id
    FROM "doctors" c JOIN "users" p ON p."id" = c."userId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'patients.createdById' AS relation, c."id" AS row_id
    FROM "patients" c JOIN "users" p ON p."id" = c."createdById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'patients.updatedById' AS relation, c."id" AS row_id
    FROM "patients" c JOIN "users" p ON p."id" = c."updatedById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'appointments.patientId' AS relation, c."id" AS row_id
    FROM "appointments" c JOIN "patients" p ON p."id" = c."patientId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'appointments.doctorId' AS relation, c."id" AS row_id
    FROM "appointments" c JOIN "doctors" p ON p."id" = c."doctorId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'appointments.createdById' AS relation, c."id" AS row_id
    FROM "appointments" c JOIN "users" p ON p."id" = c."createdById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'appointments.updatedById' AS relation, c."id" AS row_id
    FROM "appointments" c JOIN "users" p ON p."id" = c."updatedById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'appointments.visitId' AS relation, c."id" AS row_id
    FROM "appointments" c JOIN "visits" p ON p."id" = c."visitId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'visits.patientId' AS relation, c."id" AS row_id
    FROM "visits" c JOIN "patients" p ON p."id" = c."patientId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'visits.doctorId' AS relation, c."id" AS row_id
    FROM "visits" c JOIN "doctors" p ON p."id" = c."doctorId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'visits.createdById' AS relation, c."id" AS row_id
    FROM "visits" c JOIN "users" p ON p."id" = c."createdById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'visits.updatedById' AS relation, c."id" AS row_id
    FROM "visits" c JOIN "users" p ON p."id" = c."updatedById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'queue_entries.visitId' AS relation, c."id" AS row_id
    FROM "queue_entries" c JOIN "visits" p ON p."id" = c."visitId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'queue_entries.doctorId' AS relation, c."id" AS row_id
    FROM "queue_entries" c JOIN "doctors" p ON p."id" = c."doctorId"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'queue_entries.createdById' AS relation, c."id" AS row_id
    FROM "queue_entries" c JOIN "users" p ON p."id" = c."createdById"
    WHERE c."clinicId" <> p."clinicId"
    UNION ALL
    SELECT 'queue_entries.updatedById' AS relation, c."id" AS row_id
    FROM "queue_entries" c JOIN "users" p ON p."id" = c."updatedById"
    WHERE c."clinicId" <> p."clinicId"
    ) violations
    GROUP BY relation
  ) summary;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Cross-clinic references found, nothing was changed. %', problems;
  END IF;
END $$;

-- 2. Composite foreign keys ---------------------------------------------------
-- DropForeignKey
ALTER TABLE "doctors" DROP CONSTRAINT "doctors_userId_fkey";

-- DropForeignKey
ALTER TABLE "patients" DROP CONSTRAINT "patients_createdById_fkey";

-- DropForeignKey
ALTER TABLE "patients" DROP CONSTRAINT "patients_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_patientId_fkey";

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_doctorId_fkey";

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_createdById_fkey";

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_visitId_fkey";

-- DropForeignKey
ALTER TABLE "visits" DROP CONSTRAINT "visits_patientId_fkey";

-- DropForeignKey
ALTER TABLE "visits" DROP CONSTRAINT "visits_doctorId_fkey";

-- DropForeignKey
ALTER TABLE "visits" DROP CONSTRAINT "visits_createdById_fkey";

-- DropForeignKey
ALTER TABLE "visits" DROP CONSTRAINT "visits_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_visitId_fkey";

-- DropForeignKey
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_doctorId_fkey";

-- DropForeignKey
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_createdById_fkey";

-- DropForeignKey
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_updatedById_fkey";

-- CreateIndex
CREATE UNIQUE INDEX "users_id_clinicId_key" ON "users"("id", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "doctors_id_clinicId_key" ON "doctors"("id", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "doctors_userId_clinicId_key" ON "doctors"("userId", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "patients_id_clinicId_key" ON "patients"("id", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_visitId_clinicId_key" ON "appointments"("visitId", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "visits_id_clinicId_key" ON "visits"("id", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "queue_entries_visitId_clinicId_key" ON "queue_entries"("visitId", "clinicId");

-- AddForeignKey
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_createdById_clinicId_fkey" FOREIGN KEY ("createdById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("createdById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_updatedById_clinicId_fkey" FOREIGN KEY ("updatedById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("updatedById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "patients"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_doctorId_clinicId_fkey" FOREIGN KEY ("doctorId", "clinicId") REFERENCES "doctors"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_createdById_clinicId_fkey" FOREIGN KEY ("createdById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("createdById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_updatedById_clinicId_fkey" FOREIGN KEY ("updatedById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("updatedById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_visitId_clinicId_fkey" FOREIGN KEY ("visitId", "clinicId") REFERENCES "visits"("id", "clinicId") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "patients"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_doctorId_clinicId_fkey" FOREIGN KEY ("doctorId", "clinicId") REFERENCES "doctors"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_createdById_clinicId_fkey" FOREIGN KEY ("createdById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("createdById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_updatedById_clinicId_fkey" FOREIGN KEY ("updatedById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("updatedById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_visitId_clinicId_fkey" FOREIGN KEY ("visitId", "clinicId") REFERENCES "visits"("id", "clinicId") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_doctorId_clinicId_fkey" FOREIGN KEY ("doctorId", "clinicId") REFERENCES "doctors"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_createdById_clinicId_fkey" FOREIGN KEY ("createdById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("createdById") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_updatedById_clinicId_fkey" FOREIGN KEY ("updatedById", "clinicId") REFERENCES "users"("id", "clinicId") ON DELETE SET NULL ("updatedById") ON UPDATE CASCADE;

-- 3. Group roles the policies are written for. Login users are members of one
--    of them (prisma/rls/create-login-roles.sql).
DO $$
DECLARE
  wanted TEXT;
BEGIN
  FOREACH wanted IN ARRAY ARRAY['clinic_rls_tenant', 'clinic_rls_platform'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = wanted) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS', wanted);
      EXCEPTION
        WHEN duplicate_object OR unique_violation THEN NULL;
        WHEN insufficient_privilege THEN
          RAISE EXCEPTION 'Cannot create role %. Ask a database administrator to run: CREATE ROLE % NOLOGIN; then retry.', wanted, wanted;
      END;
    END IF;
  END LOOP;
END $$;

-- 4. Row Level Security. FORCE makes it apply to the table owner too.
ALTER TABLE "clinics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clinics" FORCE ROW LEVEL SECURITY;
ALTER TABLE "clinic_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clinic_settings" FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
ALTER TABLE "doctors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doctors" FORCE ROW LEVEL SECURITY;
ALTER TABLE "patients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patients" FORCE ROW LEVEL SECURITY;
ALTER TABLE "appointments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "visits" FORCE ROW LEVEL SECURITY;
ALTER TABLE "queue_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "queue_entries" FORCE ROW LEVEL SECURITY;
ALTER TABLE "refresh_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refresh_tokens" FORCE ROW LEVEL SECURITY;

-- A missing setting reads as NULL (or '' after a transaction that used it), which
-- matches no row: without a tenant context nothing is visible or writable.
CREATE POLICY "tenant_isolation" ON "clinics" FOR ALL TO clinic_rls_tenant
  USING ("id" = current_setting('app.clinic_id', true))
  WITH CHECK ("id" = current_setting('app.clinic_id', true));

-- Before login no clinic is known yet: only the clinic with exactly the slug
-- being logged in to can be read.
CREATE POLICY "login_slug_lookup" ON "clinics" FOR SELECT TO clinic_rls_tenant
  USING ("slug" = NULLIF(current_setting('app.login_slug', true), ''));

CREATE POLICY "tenant_isolation" ON "clinic_settings" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "users" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "doctors" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "patients" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "appointments" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "visits" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

CREATE POLICY "tenant_isolation" ON "queue_entries" FOR ALL TO clinic_rls_tenant
  USING ("clinicId" = current_setting('app.clinic_id', true))
  WITH CHECK ("clinicId" = current_setting('app.clinic_id', true));

-- A verified token names a user; the clinic is then taken from that user's row,
-- not from the token. Only that single row can be read this way.
CREATE POLICY "token_identity_lookup" ON "users" FOR SELECT TO clinic_rls_tenant
  USING ("id" = NULLIF(current_setting('app.auth_user_id', true), ''));

-- refresh_tokens has no clinicId: it belongs to the clinic of its user.
CREATE POLICY "tenant_isolation" ON "refresh_tokens" FOR ALL TO clinic_rls_tenant
  USING (EXISTS (
    SELECT 1 FROM "users" u
    WHERE u."id" = "refresh_tokens"."userId"
      AND u."clinicId" = current_setting('app.clinic_id', true)
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "users" u
    WHERE u."id" = "refresh_tokens"."userId"
      AND u."clinicId" = current_setting('app.clinic_id', true)
  ));

-- Platform admin / system path: every clinic, but only through its own role.
CREATE POLICY "platform_access" ON "clinics" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "clinic_settings" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "users" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "doctors" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "patients" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "appointments" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "visits" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "queue_entries" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);
CREATE POLICY "platform_access" ON "refresh_tokens" FOR ALL TO clinic_rls_platform
  USING (true) WITH CHECK (true);

-- 5. Table privileges ----------------------------------------------------------
-- No TRUNCATE (it ignores RLS), no REFERENCES, no DDL.
GRANT USAGE ON SCHEMA public TO clinic_rls_tenant, clinic_rls_platform;

-- Clinics are created, suspended and renamed-by-slug only by the platform.
GRANT SELECT ON "clinics" TO clinic_rls_tenant;
GRANT UPDATE ("name", "phone", "email", "address", "nextMrn", "updatedAt")
  ON "clinics" TO clinic_rls_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "clinic_settings", "users", "doctors", "patients", "appointments", "visits",
  "queue_entries", "refresh_tokens"
  TO clinic_rls_tenant;

GRANT SELECT, INSERT, UPDATE ON
  "clinics", "clinic_settings", "users", "doctors", "platform_admins"
  TO clinic_rls_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON "refresh_tokens" TO clinic_rls_platform;
-- The platform admin only ever counts clinical rows.
GRANT SELECT ON "patients", "appointments", "visits", "queue_entries"
  TO clinic_rls_platform;
