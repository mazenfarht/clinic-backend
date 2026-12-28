# Database-level tenant isolation

PostgreSQL itself keeps clinics apart, even if a query forgets its `clinicId`
filter: Row Level Security (RLS) plus composite foreign keys.

## Roles

| Connection | Variable | Member of | Access |
| --- | --- | --- | --- |
| Clinic traffic | `DATABASE_URL` | `clinic_rls_tenant` | one clinic per transaction |
| Platform admin, seed, housekeeping | `PLATFORM_DATABASE_URL` | `clinic_rls_platform` | all clinics; clinical tables read-only |
| Migrations | `MIGRATION_DATABASE_URL` (Docker) | table owner | schema changes |

The first two must not be superusers, have `BYPASSRLS`, or own the tables. The
server checks role flags and group membership at start-up and refuses to run
otherwise. Do not grant table ownership to either login.

## How a request is scoped

`src/config/database.ts` sets `app.clinic_id` with `set_config(..., true)` in the
same transaction as the queries, so it ends with that transaction and cannot
leak through the connection pool (PgBouncer transaction mode is compatible).

| Scope | Entered by | Can see |
| --- | --- | --- |
| clinic | `authMiddleware`, refresh, login, public routes | that clinic |
| login slug | login | the one clinic with that slug |
| token identity | `authMiddleware`, refresh | the one user row named by a verified token |
| platform | `adminAuthMiddleware`, admin login, refresh-token purge, operator scripts | all clinics |
| none | | nothing (the app throws before querying) |

Background work: there is no job system. Any new job must wrap its database
calls in `runWithClinic(id, ...)` or `runAsPlatform("job.name", ...)`. Admin
HTTP requests are logged as `[Audit] platform database access`.

Public routes have no login, so their clinic is the one in the URL, as before.

## Deploying to an existing database

Requires PostgreSQL 15 or newer. `OWNER_URL` is the current owner connection
without `?schema=...` (psql does not accept it).

1. Back up: `pg_dump -Fc "$OWNER_URL" -f before-phase3.dump` (after the
   migration, dump with a superuser or `BYPASSRLS` role).
2. Check the data, expecting 0 rows: `psql "$OWNER_URL" -f prisma/rls/preflight.sql`
3. Create the logins (needs `CREATEROLE`):
   `psql "$OWNER_URL" -v ON_ERROR_STOP=1 -v app_password=... -v platform_password=... -f prisma/rls/create-login-roles.sql`
4. Stop the application (the migration locks every clinic table).
5. Migrate as the owner: `DATABASE_URL="<owner url>" npx prisma migrate deploy`
6. Set `DATABASE_URL` and `PLATFORM_DATABASE_URL` to the two new logins, start
   the new version, and check login, one clinic screen and one admin screen.

If the migration aborts, nothing has changed. Fix the cause, run
`npx prisma migrate resolve --rolled-back 20261228120000_tenant_isolation_rls`
with the owner URL, and deploy again.

## Rollback

Stop the app, then as the owner:

```bash
psql "$OWNER_URL" -v ON_ERROR_STOP=1 --single-transaction -f prisma/rls/rollback.sql
```

Deploy the previous version with its old `DATABASE_URL`. No data is modified.
The roles remain and are harmless.

## Writing later migrations

- RLS is **forced**, so it also applies to a non-superuser owner. A migration
  that reads or changes rows would silently match nothing. Wrap it in
  `ALTER TABLE x NO FORCE ROW LEVEL SECURITY;` ... `ALTER TABLE x FORCE ROW LEVEL SECURITY;`
- A new table gets no privileges or policies automatically. Add RLS, policies
  and grants in its migration (a test fails if RLS is missing).
- Relations between clinic tables use `(id, clinicId)` composite keys. Keep
  `ON DELETE SET NULL ("column")` in SQL: without the column list PostgreSQL
  would try to null `clinicId`. Prisma prints a warning about this; it is expected.
- `prisma migrate dev` must run with the owner URL.

## Tests

Use a dedicated PostgreSQL 15+ database. Create the test logins once, then
migrate as a superuser:

```bash
psql "<superuser url>" -f tests/setup-test-db.sql
DATABASE_URL="<owner url>" npx prisma migrate deploy
npm test
```

Defaults are in `tests/env.setup.ts`. Override with `TEST_DATABASE_URL`
(clinic login), `TEST_PLATFORM_DATABASE_URL` and `TEST_OWNER_DATABASE_URL`
(superuser; used only for fixtures).

## Limits

- RLS guards against missing filters and mistakes, not against SQL injection:
  injected SQL on the clinic connection could change `app.clinic_id`.
- Foreign key and unique checks ignore RLS, so an error can reveal that an id or
  value exists.
- Each scoped query adds a transaction and a `set_config` round trip, and there
  are now two connection pools. Check `connection_limit` in both URLs.
