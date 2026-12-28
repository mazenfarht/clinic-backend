-- Read-only. Lists rows that reference a record of ANOTHER clinic. The Phase 3
-- migration refuses to run while this returns anything. Run it before deploying:
--   psql "$OWNER_URL" -f prisma/rls/preflight.sql
-- (OWNER_URL without the "?schema=" suffix.) Expected result: 0 rows.
SELECT * FROM (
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
ORDER BY relation, row_id;
