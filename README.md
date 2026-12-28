# Clinic Backend

A multi-clinic management API: patients, appointments, online booking, a live
waiting-room queue, visits and a dashboard. Built with **Express 5, TypeScript,
Prisma and PostgreSQL**.

One deployment serves many clinics. Every record belongs to a clinic, and every
query is scoped to the clinic of the signed-in user.

---

## Table of contents

1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Quick start](#quick-start)
4. [Configuration](#configuration)
5. [Scripts](#scripts)
6. [Who can do what](#who-can-do-what)
7. [API overview](#api-overview)
8. [How the queue works](#how-the-queue-works)
9. [Data model](#data-model)
10. [Project structure](#project-structure)
11. [Testing](#testing)
12. [Deployment](#deployment)
13. [Security notes](#security-notes)
14. [More documentation](#more-documentation)

---

## Features

- **Multi-clinic (multi-tenant)**: a platform admin creates clinics; each clinic
  has its own doctors, staff, patients and settings.
- **Patients**: soft delete and restore, automatic medical record numbers per
  clinic (`MRN-000001`, `MRN-000002`, ...).
- **Appointments**: working hours per weekday, slot duration, daily patient
  limit, and a status flow (`SCHEDULED`, `CONFIRMED`, `COMPLETED`, `CANCELLED`,
  `NO_SHOW`).
- **Public booking**: a clinic website can list doctors, show free slots,
  register a patient and book without an account.
- **Live queue, one per doctor per day**: check-in, call next, skip, recall,
  serve, reserved slots for VIP numbers, and a public waiting-room screen.
- **Visits**: chief complaint, diagnosis, treatment and prescription, written
  by the doctor.
- **Dashboard**: overview, today, queue, appointments, patients and analytics.
- **Role based access**: platform admin, clinic administrator, doctor and
  receptionist, with doctors seeing only their own medical data and
  receptionists never seeing diagnosis, treatment or prescription.

## Tech stack

| Area | Choice |
| --- | --- |
| Runtime | Node.js 22 |
| Language | TypeScript (strict) |
| Web framework | Express 5 |
| Database | PostgreSQL 16 |
| ORM and migrations | Prisma 6 |
| Validation | Zod |
| Auth | JWT access and refresh tokens, bcrypt password hashing |
| Hardening | helmet, CORS allow-list, express-rate-limit (counters in Redis), compression |
| Logging | winston (daily rotating files) and morgan |
| Tests | Jest, ts-jest, supertest |
| Packaging | Docker (multi-stage) and docker compose |

---

## Quick start

### Prerequisites

- Node.js 22 or newer
- PostgreSQL 16 (or Docker, see below)
- Redis 6 or newer for rate limiting. Optional for a single instance, required
  when you run more than one (see [Rate limits](#rate-limits))
- npm

### Run locally

```bash
# 1. Install dependencies (also runs `prisma generate`)
npm ci

# 2. Create your environment file and fill in the values
cp .env.example .env
#    Windows PowerShell: Copy-Item .env.example .env

# 3. Create the restricted database logins and the schema. Read
#    docs/DATABASE-ISOLATION.md first; migrations use the owner login.
DATABASE_URL="<owner url>" npm run prisma:deploy

# 4. (Optional) load a demo clinic, two demo doctors and a platform admin
npm run seed

# 5. Start the API with auto-reload
npm run dev
```

The API listens on `http://localhost:5000`. Check it:

```bash
curl http://localhost:5000/api/v1/health
```

### Run with Docker

`docker compose` starts PostgreSQL and the API together. Migrations are applied
automatically when the API container starts.

```bash
cp .env.example .env     # the JWT secrets must be set; DATABASE_URL is
                         # overridden by docker-compose.yml
docker compose up --build
```

The restricted database logins are created only when the database volume is
empty. For an existing volume, run `prisma/rls/create-login-roles.sql` first
(see [docs/DATABASE-ISOLATION.md](docs/DATABASE-ISOLATION.md)).

To load demo data, run the seed from your machine (the production image does
not ship dev tools such as `tsx`). It uses `PLATFORM_DATABASE_URL`, which the
`.env.example` value already points at the compose database:

```bash
npm run seed
```

### What the seed creates

- A platform admin, **only if** `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD`
  are set. There is no default admin password.
- A clinic called `Demo Clinic` with default settings.
- Two demo doctors (`SEED_DOCTOR_EMAIL` or `doctor@clinic.com`, and a `+cardio`
  variant). The first is the clinic administrator.

The seed is idempotent. Its defaults are public, so **never run it in
production with the default passwords.**

---

## Configuration

All settings come from environment variables (loaded from `.env`). The app
refuses to start if a required one is missing.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | | Restricted clinic login, subject to Row Level Security ([details](docs/DATABASE-ISOLATION.md)) |
| `PLATFORM_DATABASE_URL` | yes | | Restricted platform login |
| `MIGRATION_DATABASE_URL` | Docker only | | Owner login used for migrations |
| `JWT_SECRET` | yes | | Signs clinic access tokens |
| `JWT_REFRESH_SECRET` | yes | | Signs clinic refresh tokens |
| `ADMIN_JWT_SECRET` | yes | | Signs platform admin tokens. Must differ from the two above |
| `PORT` | no | `5000` | HTTP port |
| `HOST` | no | `0.0.0.0` | Bind address |
| `NODE_ENV` | no | `development` | `development`, `production` or `test` |
| `JWT_EXPIRES_IN` | no | `15m` | Access token lifetime |
| `JWT_REFRESH_EXPIRES_IN` | no | `30d` | Refresh token lifetime |
| `ADMIN_JWT_EXPIRES_IN` | no | `8h` | Platform admin token lifetime (no refresh token) |
| `BCRYPT_SALT_ROUNDS` | no | `12` | bcrypt cost |
| `CORS_ORIGIN` | no | `http://localhost:3000` | Allowed origins, comma separated |
| `REDIS_URL` | no | | Redis for shared rate-limit counters, e.g. `redis://localhost:6379`. Without it each process counts on its own |
| `REDIS_KEY_PREFIX` | no | `clinic:` | Prefix for every key the API writes to Redis |
| `REDIS_CONNECT_TIMEOUT_MS`, `REDIS_COMMAND_TIMEOUT_MS` | no | `2000`, `1000` | How long to wait for Redis before falling back |
| `RATE_LIMIT_ENABLED` | no | `true` (`false` when `NODE_ENV=test`) | Master switch |
| `RATE_LIMIT_ON_REDIS_ERROR` | no | `memory` | When Redis is unreachable: `memory` keeps limiting with per-process counters, `allow` stops limiting |
| `RATE_LIMIT_WINDOW_MS` | no | `900000` | Window for the IP, user and clinic limits |
| `RATE_LIMIT_IP_MAX` | no | `1500` | Requests per window per IP (old name: `RATE_LIMIT_MAX`) |
| `RATE_LIMIT_USER_MAX`, `RATE_LIMIT_CLINIC_MAX` | no | `1000`, `6000` | Authenticated requests per window per user and per clinic |
| `RATE_LIMIT_LOGIN_ACCOUNT_MAX` | no | `10` | Failed logins per account per window |
| `RATE_LIMIT_LOGIN_IP_MAX` | no | `100` | Login attempts per IP per window |
| `RATE_LIMIT_LOGIN_WINDOW_MS` | no | `900000` | Window for the two login limits |
| `RATE_LIMIT_REFRESH_ACCOUNT_MAX`, `RATE_LIMIT_REFRESH_IP_MAX` | no | `30`, `300` | Token refreshes per user and per IP per window |
| `RATE_LIMIT_REFRESH_WINDOW_MS` | no | `900000` | Window for the two refresh limits |
| `RATE_LIMIT_ADMIN_AUTH_MAX`, `RATE_LIMIT_ADMIN_WRITE_MAX` | no | `10`, `30` | Platform admin password changes and writes per IP per 15 min |
| `RATE_LIMIT_PUBLIC_WRITE_MAX` | no | `20` | Public lookup, register and booking per IP per 15 min |
| `RATE_LIMIT_WAITING_SCREEN_MAX`, `RATE_LIMIT_WAITING_SCREEN_WINDOW_MS` | no | `60`, `60000` | Waiting-room screen requests per IP per window |
| `CLINIC_TIMEZONE` | no | `Africa/Cairo` | Decides what "today" means for queues and bookings |
| `LOG_LEVEL` | no | `info` | winston level |
| `LOG_DIR` | no | `logs` | Log folder |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `SUPER_ADMIN_NAME` | seed only | | First platform admin |
| `SEED_DOCTOR_EMAIL`, `SEED_DOCTOR_PASSWORD` | seed only | `doctor@clinic.com`, `ChangeMe123!` | Demo doctor |

Generate strong secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start with auto-reload (`tsx watch`) |
| `npm run build` | Generate the Prisma client and compile to `dist/` |
| `npm start` | Run the compiled server (`dist/server.js`) |
| `npm run typecheck` | Type-check without emitting files |
| `npm run prisma:migrate` | Create and apply a migration in development |
| `npm run prisma:deploy` | Apply pending migrations (production and CI) |
| `npm run prisma:studio` | Open Prisma Studio |
| `npm run seed` | Load demo data |

---

## Who can do what

There are two separate token families. A clinic token can never be used as a
platform admin token, and the other way round.

| Actor | Signs in at | Can |
| --- | --- | --- |
| **Platform admin** | `POST /admin/auth/login` | Create and manage clinics, add doctors, reset user passwords, see platform stats |
| **Clinic administrator** (a doctor with `isClinicAdmin`) | `POST /auth/login` | Everything a doctor can, plus change clinic settings and manage staff accounts |
| **Doctor** | `POST /auth/login` | Run their queue, write visits, see and manage their own patients' medical data, edit their own profile |
| **Receptionist** | `POST /auth/login` | Manage patients, appointments and the queue. Never receives diagnosis, treatment or prescription |
| **Public visitor** | none | Use the `/public` booking and waiting-screen endpoints |

Details that matter:

- A doctor only sees visits and appointments that belong to them. Another
  doctor's diagnoses never appear in the shared patient record.
- Receptionist responses have `diagnosis`, `treatment` and `prescription`
  removed everywhere (visits, appointments, patients, dashboard).
- Doctors are created by the platform admin (`POST /admin/clinics` and
  `POST /admin/clinics/:id/doctors`), never by another doctor.
- The doctor created together with a clinic is its administrator. A clinic
  administrator can grant or revoke the role on another doctor with
  `PATCH /users/:id/admin`.

---

## API overview

- **Base URL:** `http://localhost:5000/api/v1`
- **Auth header:** `Authorization: Bearer <accessToken>`
- **Format:** JSON in and out. Dates are `YYYY-MM-DD` and are validated as real
  calendar dates (`2026-02-31` is rejected, not rolled over).

Every response uses the same envelope:

```json
{ "success": true, "message": "Success", "data": {}, "meta": { "page": 1, "limit": 20, "total": 120, "totalPages": 6 } }
```

```json
{ "success": false, "message": "Validation failed", "errors": [{ "field": "reason" }] }
```

`meta` appears on paginated lists only.

### Authentication flow

1. `POST /auth/login` with `{ "clinicSlug", "email", "password" }` returns an
   access token and a refresh token. The slug identifies the clinic; the same
   email may exist in several clinics.
2. Send the access token on every request. It lasts 15 minutes by default.
3. When it expires, call `POST /auth/refresh` with the refresh token.
4. `POST /auth/logout` revokes the refresh token.

### Endpoints

| Area | Endpoints | Access |
| --- | --- | --- |
| Health | `GET /health` | public |
| Auth | `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/change-password` | login and refresh public, the rest signed in |
| Patients | `GET/POST /patients`, `GET/PATCH/DELETE /patients/:id`, `PATCH /patients/:id/restore` | doctor, receptionist |
| Appointments | `GET/POST /appointments`, `GET/PATCH /appointments/:id`, `PATCH /appointments/:id/{confirm,cancel,complete,no-show}` | doctor, receptionist |
| Queue | `GET /queue`, `GET /queue/status`, `GET /queue/statistics`, `GET /queue/:id`, `POST /queue/{check-in,reserve,call-next,reset}`, `POST /queue/:id/check-in`, `PATCH /queue/:id/{start,serve,skip,recall,cancel}` | doctor, receptionist |
| Visits | `GET /visits`, `GET /visits/:id`, `GET /patients/:patientId/visits` (read: doctor, receptionist), `POST /visits`, `PATCH/DELETE /visits/:id` (doctor only) | see left |
| Dashboard | `GET /dashboard/{overview,today,queue,appointments,patients,analytics}` | doctor, receptionist |
| Doctors | `GET /doctors`, `PATCH /doctors/:id` (own profile only) | list: doctor, receptionist. Edit: doctor |
| Clinic settings | `GET /clinic-settings` (doctor), `PATCH /clinic-settings` (clinic administrator) | see left |
| Staff accounts | `POST /users/receptionist`, `GET /users`, `PATCH /users/:id/status`, `PATCH /users/:id/admin` | clinic administrator |
| Public booking | `GET /public/clinics/:clinicId/{doctors,availability,waiting-screen}`, `POST /public/clinics/:clinicId/{patients/lookup,patients/register,appointments}` | public, rate limited |
| Platform admin | `POST /admin/auth/login`, `GET /admin/auth/me`, `POST /admin/auth/logout`, `GET/POST /admin/clinics`, `GET/PATCH /admin/clinics/:id`, `PATCH /admin/clinics/:id/status`, `POST /admin/clinics/:id/doctors`, `POST /admin/clinics/:id/users/:userId/reset-password`, `GET /admin/stats` | platform admin |

For request and response bodies, see [More documentation](#more-documentation).

### Rate limits

Limits are counted per **account** and per **clinic**, not only per IP address,
because every employee of a clinic usually shares one public IP. There are three
layers:

| Layer | Applies to | Default |
| --- | --- | --- |
| IP address | Every request. An abuse backstop, deliberately generous | 1500 per 15 min |
| Account | Login: **failed** attempts per email, from any IP | 10 per 15 min |
| | Login: all attempts per IP (credential stuffing) | 100 per 15 min |
| | Token refresh: per user, plus per IP | 30 and 300 per 15 min |
| User and clinic | Every authenticated request | 1000 per user, 6000 per clinic per 15 min |
| Public booking | Lookup, register, booking (per IP) | 20 per 15 min |
| Public waiting screen | Per IP | 60 per minute |
| Platform admin | Login like clinic login; password change 10 and writes 30 per IP | per 15 min |

Things worth knowing:

- Successful logins are not counted against an account, so twelve colleagues
  signing in from the same network never block each other.
- Login and refresh have separate limits. A refresh uses the signed refresh
  token to find the user, so a forged token cannot use up someone else's limit.
- Counters in the account limiter are keyed by a hash of the email, so no email
  address is stored in Redis.
- An account that is under a brute-force attack is locked for the rest of the
  window, including for its owner. Lower or raise `RATE_LIMIT_LOGIN_ACCOUNT_MAX`
  to balance protection and convenience.
- All values above are environment variables (see the table above).

#### Redis

Counters are stored in Redis so that every backend instance shares them.

```bash
# local development
docker run -d --name clinic-redis -p 6379:6379 redis:7-alpine redis-server --save "" --appendonly no
# then in .env
REDIS_URL=redis://localhost:6379
```

`docker compose up` already starts Redis and sets `REDIS_URL` for the API. The
counters are temporary, so Redis needs no persistence or backup. Use a
password or TLS (`rediss://`) for a Redis that is reachable from outside your
private network.

If Redis stops, the API keeps running: by default each instance falls back to
its own in-memory counters (brute-force protection stays on, but is no longer
shared between instances), and it switches back by itself when Redis returns.
Set `RATE_LIMIT_ON_REDIS_ERROR=allow` to stop limiting during an outage
instead. With `REDIS_URL` unset, every process counts on its own; the server
logs a warning in production, because two instances would then allow twice the
limit.

To run the Redis tests: `TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test`.
Without `TEST_REDIS_URL` they are skipped. The outage tests also need the
`redis-server` binary.

---

## How the queue works

Each doctor has their own queue for each calendar day (in `CLINIC_TIMEZONE`).
An entry moves through `WAITING`, `IN_PROGRESS`, then `SERVED` (or `CANCELLED`).

**Who is called next** (`POST /queue/call-next`):

1. Scheduled patients, by appointment time. A patient who arrives late waits for
   up to three later checked-in patients before being called.
2. Then checked-in reserved patients, by their reserved number (1 to 3).
3. Then walk-ins, in arrival order.

**Skip** (`PATCH /queue/:id/skip`): the patient goes back to `WAITING` on hold
and returns after **3 other patients have been served**, at their normal place.
With `A, B, C, D, E` and A skipped, the order becomes `B, C, D, A, E`. Skipping
again starts a new hold. If nobody else is waiting, the patient is called again
at once.

**Reserved slots** hold a queue number for someone who has not arrived yet:

1. `POST /queue/reserve` holds the number.
2. The slot can never be called while nobody is checked in.
3. When the person arrives, `POST /queue/:id/check-in` with `{ "patientId" }`
   turns the slot into a real queue entry, which then follows the order above.

The public waiting screen (`GET /public/clinics/:clinicId/waiting-screen`) shows
the current patient and who is next, with names masked.

---

## Data model

The entity relationship diagram is in [`ERD Clinic.png`](ERD%20Clinic.png).

| Model | Purpose |
| --- | --- |
| `Clinic`, `ClinicSettings` | A tenant, with working hours, slot length, daily limit and waiting-screen mode |
| `User` | A clinic login with role `DOCTOR` or `RECEPTIONIST` and the `isClinicAdmin` flag |
| `Doctor` | Doctor profile (specialty) linked to a user |
| `Patient` | Clinic patient with an MRN, soft deleted |
| `Appointment` | A booked slot with a status |
| `Visit` | One consultation: complaint, diagnosis, treatment, prescription |
| `QueueEntry` | A place in a doctor's queue for one day |
| `RefreshToken` | Server-side refresh tokens, revocable |
| `PlatformAdmin` | Platform-level admin, separate from clinic users |

Migrations live in `prisma/migrations`. Never edit one that has been applied;
add a new one with `npm run prisma:migrate`.

---

## Project structure

```
.
├── prisma/
│   ├── schema.prisma          # data model
│   ├── migrations/            # SQL migrations
│   └── seed.ts                # demo data
├── src/
│   ├── server.ts              # HTTP server, graceful shutdown
│   ├── app.ts                 # middleware stack
│   ├── config/                # env validation, database client
│   ├── routes/index.ts        # mounts every module under /api/v1
│   ├── middleware/            # errors, 404, rate limits, logging,
│   │                          # receptionist data redaction
│   ├── modules/
│   │   ├── auth/  users/  doctors/  clinic-settings/
│   │   ├── patients/  appointments/  visits/
│   │   ├── queue/  dashboard/  public/
│   │   └── admin/             # platform admin (auth, clinics, stats)
│   └── shared/                # errors, response helpers, date and time utils
├── tests/
│   ├── unit/                  # no database needed
│   ├── integration/           # full HTTP tests against PostgreSQL
│   └── helpers/               # app, prisma client, factories
├── Dockerfile
└── docker-compose.yml
```

Each module follows the same layers:
`*.routes.ts` -> `*.controller.ts` -> `*.service.ts`, with Zod schemas in
`*.validation.ts` and types in `*.types.ts`. Controllers parse input and call a
service; services hold the business rules and talk to Prisma.

---

## Testing

```bash
# Unit tests: no database required
npx jest tests/unit

# Integration tests: need a PostgreSQL test database
npx jest tests/integration

# Everything
npx jest
```

Type-check the source and the tests:

```bash
npm run typecheck
npx tsc --noEmit -p tests/tsconfig.json
```

Integration tests create and delete their own data, but they **write to the
database they connect to**, so use a dedicated empty one. They need the test
logins and three connection strings, described in
[docs/DATABASE-ISOLATION.md](docs/DATABASE-ISOLATION.md#tests). Prepare the
database with the owner login:

```bash
# bash
DATABASE_URL="<your test database url>" npm run prisma:deploy
```

```powershell
# PowerShell
$env:DATABASE_URL="<your test database url>"
npm run prisma:deploy
```

Tests run in a single worker (`maxWorkers: 1`) because they share one database.

---

## Deployment

The `Dockerfile` builds in two stages and runs as `node:22-slim`. On start the
container runs `prisma migrate deploy` and then the server on port `5000`.

Checklist:

1. Set strong, distinct `JWT_SECRET`, `JWT_REFRESH_SECRET` and `ADMIN_JWT_SECRET`.
2. Set `NODE_ENV=production`.
3. Set `CORS_ORIGIN` to your real frontend origin(s).
   Also set up the database logins (`DATABASE_URL`, `PLATFORM_DATABASE_URL`,
   `MIGRATION_DATABASE_URL`) as in [docs/DATABASE-ISOLATION.md](docs/DATABASE-ISOLATION.md).
4. Point `DATABASE_URL` at a managed PostgreSQL with backups.
5. Create the first platform admin once, with `SUPER_ADMIN_EMAIL` and
   `SUPER_ADMIN_PASSWORD` set and the seed run from a trusted machine. Do not
   keep the demo doctors or their default password.
6. Put the API behind HTTPS. `trust proxy` is set to 1, so run it behind one
   reverse proxy or load balancer so rate limiting sees real client IPs.
7. Use `GET /api/v1/health` for health checks.

### Upgrading to clinic-slug login

The `clinic_slug_and_normalized_email` migration gives every clinic a slug
(from its name), lowercases and trims stored login emails, and stops without
changing anything if two accounts of one clinic would then collide. Check for
that before deploying (no rows means safe):

```sql
SELECT "clinicId", array_agg("id") AS user_ids
FROM "users"
GROUP BY "clinicId", lower(btrim("email", E' \t\n\r\f\x0B'))
HAVING count(*) > 1;
```

If it did stop, change the email of all but one account in each group, run
`npx prisma migrate resolve --rolled-back 20261227120000_clinic_slug_and_normalized_email`,
then deploy again. Afterwards list the slugs with
`SELECT "name", "slug" FROM "clinics";`. Login now requires `clinicSlug`, so
deploy the frontend change together with the backend.

---

## Security notes

- Passwords are hashed with bcrypt. Login, refresh and admin endpoints are
  rate limited more strictly than the rest of the API.
- Access tokens are short lived. Refresh tokens are stored server-side and are
  revoked on logout and when an account is deactivated.
- Platform admin and clinic tokens use different secrets and cannot be mixed.
- Doctors cannot read each other's medical data, and receptionists never
  receive diagnosis, treatment or prescription.
- Only clinic administrators can change clinic settings or manage staff.

**Known limitation: public booking has no phone verification.** Anyone who
knows a registered patient's phone number can look up that patient and book an
appointment in their name, and the booking response includes the patient's full
name. Only the IP rate limiter protects these endpoints. If your clinic needs
stronger guarantees, add a verification step (for example an SMS code) before
the booking endpoints. See [`SECURITY-FIXES.md`](SECURITY-FIXES.md).

---

## More documentation

| File | What is in it |
| --- | --- |
| [`API-Reference.md`](API-Reference.md) | Short reference with sample requests |
| [`Api-Doc.md`](Api-Doc.md) | Detailed API documentation and a frontend integration guide |
| [`Clinic-API-Postman-Testing-Guide.md`](Clinic-API-Postman-Testing-Guide.md) | Step-by-step manual testing guide for Postman |
| [`SECURITY-FIXES.md`](SECURITY-FIXES.md) | Queue, privacy, permission and date fixes, with deploy steps |
| [`ERD Clinic.png`](ERD%20Clinic.png) | Database diagram |

> The API documents above may lag behind the code. When they disagree, the
> route files in `src/modules/*/*.routes.ts` are the source of truth.

## License

ISC
