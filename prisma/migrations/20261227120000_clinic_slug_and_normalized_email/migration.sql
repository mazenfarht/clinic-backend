-- Multi-clinic authentication: clinic slug + normalized user emails ----------
-- All or nothing: Prisma sends the file as one multi-statement query, which
-- PostgreSQL runs as a single transaction. No explicit BEGIN/COMMIT, so that the
-- real error (not "transaction is aborted") is reported.
LOCK TABLE "clinics", "users" IN SHARE ROW EXCLUSIVE MODE;

-- Stop if two accounts of one clinic differ only by case / surrounding
-- whitespace. Accounts are never merged or deleted automatically.
DO $$
DECLARE
  duplicates TEXT;
BEGIN
  SELECT string_agg(format('clinic %s: users %s', d."clinicId", d."ids"), '; ')
  INTO duplicates
  FROM (
    SELECT "clinicId", string_agg("id", ', ' ORDER BY "createdAt", "id") AS "ids"
    FROM "users"
    GROUP BY "clinicId", lower(btrim("email", E' \t\n\r\f\x0B'))
    HAVING count(*) > 1
  ) d;

  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate emails after normalization, nothing was changed. Give all but one account of each group a different email, then retry. %', duplicates;
  END IF;
END $$;

-- Store existing login emails in their normalized form (same account, same
-- password, same sessions).
UPDATE "users"
SET "email" = lower(btrim("email", E' \t\n\r\f\x0B'))
WHERE "email" <> lower(btrim("email", E' \t\n\r\f\x0B'));

-- Expression index, managed manually (Prisma cannot express it).
CREATE UNIQUE INDEX "users_clinicId_email_normalized_key"
  ON "users"("clinicId", lower(btrim("email", E' \t\n\r\f\x0B')));

ALTER TABLE "clinics" ADD COLUMN "slug" TEXT;

-- Backfill: slug from the clinic name (same rule as slugifyClinicName). Names
-- with no latin letters or digits get "clinic-<8 characters of the id>".
DO $$
DECLARE
  c RECORD;
  base TEXT;
  candidate TEXT;
  n INTEGER;
BEGIN
  FOR c IN SELECT "id", "name" FROM "clinics" ORDER BY "createdAt", "id" LOOP
    base := btrim(left(btrim(regexp_replace(lower(c."name"), '[^a-z0-9]+', '-', 'g'), '-'), 50), '-');
    IF base = '' THEN
      base := 'clinic-' || left(replace(c."id", '-', ''), 8);
    END IF;

    candidate := base;
    n := 2;
    WHILE EXISTS (SELECT 1 FROM "clinics" WHERE "slug" = candidate) LOOP
      candidate := base || '-' || n;
      n := n + 1;
    END LOOP;

    UPDATE "clinics" SET "slug" = candidate WHERE "id" = c."id";
  END LOOP;
END $$;

ALTER TABLE "clinics" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "clinics_slug_key" ON "clinics"("slug");
