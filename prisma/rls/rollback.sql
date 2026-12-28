-- Undoes migration 20261228120000_tenant_isolation_rls. No data is touched.
-- Deploy the previous application version together with this.
--   psql "$OWNER_URL" -v ON_ERROR_STOP=1 --single-transaction -f prisma/rls/rollback.sql
DROP POLICY IF EXISTS "platform_access" ON "clinics";
DROP POLICY IF EXISTS "tenant_isolation" ON "clinics";
ALTER TABLE "clinics" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "clinics" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "clinic_settings";
DROP POLICY IF EXISTS "tenant_isolation" ON "clinic_settings";
ALTER TABLE "clinic_settings" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "clinic_settings" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "users";
DROP POLICY IF EXISTS "tenant_isolation" ON "users";
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "users" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "doctors";
DROP POLICY IF EXISTS "tenant_isolation" ON "doctors";
ALTER TABLE "doctors" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "doctors" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "patients";
DROP POLICY IF EXISTS "tenant_isolation" ON "patients";
ALTER TABLE "patients" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "patients" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "appointments";
DROP POLICY IF EXISTS "tenant_isolation" ON "appointments";
ALTER TABLE "appointments" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "appointments" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "visits";
DROP POLICY IF EXISTS "tenant_isolation" ON "visits";
ALTER TABLE "visits" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "visits" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "queue_entries";
DROP POLICY IF EXISTS "tenant_isolation" ON "queue_entries";
ALTER TABLE "queue_entries" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "queue_entries" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "platform_access" ON "refresh_tokens";
DROP POLICY IF EXISTS "tenant_isolation" ON "refresh_tokens";
ALTER TABLE "refresh_tokens" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "refresh_tokens" DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "login_slug_lookup" ON "clinics";
DROP POLICY IF EXISTS "token_identity_lookup" ON "users";

ALTER TABLE "doctors" DROP CONSTRAINT "doctors_userId_clinicId_fkey";
ALTER TABLE "patients" DROP CONSTRAINT "patients_createdById_clinicId_fkey";
ALTER TABLE "patients" DROP CONSTRAINT "patients_updatedById_clinicId_fkey";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_patientId_clinicId_fkey";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_doctorId_clinicId_fkey";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_createdById_clinicId_fkey";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_updatedById_clinicId_fkey";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_visitId_clinicId_fkey";
ALTER TABLE "visits" DROP CONSTRAINT "visits_patientId_clinicId_fkey";
ALTER TABLE "visits" DROP CONSTRAINT "visits_doctorId_clinicId_fkey";
ALTER TABLE "visits" DROP CONSTRAINT "visits_createdById_clinicId_fkey";
ALTER TABLE "visits" DROP CONSTRAINT "visits_updatedById_clinicId_fkey";
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_visitId_clinicId_fkey";
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_doctorId_clinicId_fkey";
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_createdById_clinicId_fkey";
ALTER TABLE "queue_entries" DROP CONSTRAINT "queue_entries_updatedById_clinicId_fkey";

ALTER TABLE "doctors" ADD CONSTRAINT "doctors_userId_fkey" FOREIGN KEY ("userId")
  REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patients" ADD CONSTRAINT "patients_createdById_fkey" FOREIGN KEY ("createdById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "patients" ADD CONSTRAINT "patients_updatedById_fkey" FOREIGN KEY ("updatedById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patientId_fkey" FOREIGN KEY ("patientId")
  REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_doctorId_fkey" FOREIGN KEY ("doctorId")
  REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_createdById_fkey" FOREIGN KEY ("createdById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_updatedById_fkey" FOREIGN KEY ("updatedById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_visitId_fkey" FOREIGN KEY ("visitId")
  REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "visits" ADD CONSTRAINT "visits_patientId_fkey" FOREIGN KEY ("patientId")
  REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visits" ADD CONSTRAINT "visits_doctorId_fkey" FOREIGN KEY ("doctorId")
  REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visits" ADD CONSTRAINT "visits_createdById_fkey" FOREIGN KEY ("createdById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "visits" ADD CONSTRAINT "visits_updatedById_fkey" FOREIGN KEY ("updatedById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_visitId_fkey" FOREIGN KEY ("visitId")
  REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_doctorId_fkey" FOREIGN KEY ("doctorId")
  REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_createdById_fkey" FOREIGN KEY ("createdById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_updatedById_fkey" FOREIGN KEY ("updatedById")
  REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP INDEX "users_id_clinicId_key";
DROP INDEX "doctors_id_clinicId_key";
DROP INDEX "doctors_userId_clinicId_key";
DROP INDEX "patients_id_clinicId_key";
DROP INDEX "appointments_visitId_clinicId_key";
DROP INDEX "visits_id_clinicId_key";
DROP INDEX "queue_entries_visitId_clinicId_key";

DELETE FROM "_prisma_migrations"
WHERE "migration_name" = '20261228120000_tenant_isolation_rls';
