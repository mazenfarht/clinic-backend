// src/config/database.ts
//
// The default export looks like a PrismaClient, but every query runs under the
// current scope from tenant-context.ts:
//
//   tenant, login, identity -> restricted role (DATABASE_URL). The setting PostgreSQL's
//                     RLS policies read is set with set_config(..., true), i.e.
//                     LOCAL to the same transaction as the query, so it cannot
//                     survive on a pooled connection.
//   platform       -> separate role (PLATFORM_DATABASE_URL).
//   no scope       -> TenantContextMissingError (RLS would deny it anyway).

import { PrismaClient, Prisma } from "@prisma/client";
import {
  dbScope,
  TenantContextMissingError,
  type DbScope,
} from "./tenant-context";

// ---------------------------------------------------------------------------
// Type augmentation — teaches TypeScript that globalThis can hold our clients.
// ---------------------------------------------------------------------------
type Clients = { tenant: PrismaClient; platform: PrismaClient };

declare global {
  // eslint-disable-next-line no-var
  var __prismaClients: Clients | undefined;
}

// ---------------------------------------------------------------------------
// Log configuration per environment.
//
// Development  → emit 'query' so engineers can see every SQL statement and
//                catch N+1 problems during feature development.
// Production   → emit only 'warn' and 'error' to keep log volume low.
//                'info' is excluded because it logs on every $connect call.
// ---------------------------------------------------------------------------
const developmentLogLevels: Prisma.LogLevel[] = [
  "query",
  "info",
  "warn",
  "error",
];
const productionLogLevels: Prisma.LogLevel[] = ["warn", "error"];

function createPrismaClient(urlVariable: string): PrismaClient {
  const url = process.env[urlVariable];
  if (!url) {
    throw new Error(
      `[Config] Missing required environment variable: ${urlVariable}`
    );
  }

  return new PrismaClient({
    datasourceUrl: url,
    log:
      process.env.NODE_ENV === "production"
        ? productionLogLevels
        : developmentLogLevels,
    errorFormat:
      process.env.NODE_ENV === "production"
        ? "minimal" // shorter messages, no colour codes in log files
        : "pretty", // coloured, multi-line output in the terminal
  });
}

// ---------------------------------------------------------------------------
// Singletons (kept on globalThis in development so restarts do not leak pools)
// ---------------------------------------------------------------------------
const clients: Clients = globalThis.__prismaClients ?? {
  tenant: createPrismaClient("DATABASE_URL"),
  platform: createPrismaClient("PLATFORM_DATABASE_URL"),
};

if (process.env.NODE_ENV !== "production") {
  globalThis.__prismaClients = clients;
}

// ---------------------------------------------------------------------------
// Scoped execution
// ---------------------------------------------------------------------------

type Operation = (db: any) => Prisma.PrismaPromise<unknown>;

function currentScope(): DbScope {
  const scope = dbScope.getStore();
  if (!scope) throw new TenantContextMissingError();
  return scope;
}

const clientFor = (scope: DbScope): PrismaClient =>
  scope.kind === "platform" ? clients.platform : clients.tenant;

// The statement that binds a restricted-role transaction to its scope.
// The third argument `true` makes the setting transaction-local.
function bindScope(
  db: Prisma.TransactionClient,
  scope: DbScope
): Prisma.PrismaPromise<unknown> | null {
  if (scope.kind === "tenant") {
    return db.$executeRaw`SELECT set_config('app.clinic_id', ${scope.clinicId}, true)`;
  }
  if (scope.kind === "login") {
    return db.$executeRaw`SELECT set_config('app.login_slug', ${scope.slug}, true)`;
  }
  if (scope.kind === "identity") {
    return db.$executeRaw`SELECT set_config('app.auth_user_id', ${scope.userId}, true)`;
  }
  return null;
}

// Runs operations atomically, in order, in one scoped transaction. Inside an
// interactive transaction they join it instead (no nesting).
async function runOperations(
  scope: DbScope,
  operations: Operation[]
): Promise<unknown[]> {
  if (scope.tx) {
    const results: unknown[] = [];
    for (const operation of operations) results.push(await operation(scope.tx));
    return results;
  }

  const client = clientFor(scope);
  const bind = bindScope(client, scope);
  const queries = operations.map((operation) => operation(client));

  // A single platform query needs no setup, so no transaction either.
  if (!bind && queries.length === 1) return [await queries[0]];

  const results = await client.$transaction(bind ? [bind, ...queries] : queries);
  return bind ? results.slice(1) : results;
}

// Like a PrismaPromise, nothing runs until it is awaited, so it can also be
// collected into prisma.$transaction([...]). The scope is captured when the
// query is written, not when it happens to be awaited.
class ScopedQuery implements PromiseLike<unknown> {
  private started?: Promise<unknown>;

  constructor(
    readonly scope: DbScope,
    readonly operation: Operation
  ) {}

  private start(): Promise<unknown> {
    this.started ??= runOperations(this.scope, [this.operation]).then(
      (results) => results[0]
    );
    return this.started;
  }

  then<A = unknown, B = never>(
    onFulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return this.start().then(onFulfilled, onRejected);
  }

  catch<B = never>(
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null
  ): Promise<unknown> {
    return this.start().catch(onRejected);
  }

  finally(onFinally?: (() => void) | null): Promise<unknown> {
    return this.start().finally(onFinally);
  }
}

function scopedTransaction(
  input: ScopedQuery[] | ((tx: Prisma.TransactionClient) => Promise<unknown>),
  options?: {
    maxWait?: number;
    timeout?: number;
    isolationLevel?: Prisma.TransactionIsolationLevel;
  }
): Promise<unknown> {
  const scope = currentScope();

  if (Array.isArray(input)) {
    return runOperations(
      scope,
      input.map((query) => query.operation)
    );
  }

  if (scope.tx) return input(scope.tx);

  return clientFor(scope).$transaction(
    async (tx) => {
      await bindScope(tx, scope);
      return dbScope.run({ ...scope, tx }, () => input(tx));
    },
    // Single queries are now transactions too, so wait for a free connection as
    // long as a plain query would (Prisma's pool timeout) instead of 2s.
    { maxWait: 10_000, ...options }
  );
}

const modelDelegates = new Map<string, object>();

function modelDelegate(model: string): object {
  let delegate = modelDelegates.get(model);
  if (!delegate) {
    delegate = new Proxy(
      {},
      {
        get: (_target, method) => {
          if (typeof method !== "string") return undefined;
          return (args?: unknown) =>
            new ScopedQuery(currentScope(), (db) => db[model][method](args));
        },
      }
    );
    modelDelegates.set(model, delegate);
  }
  return delegate;
}

const facade: Record<string, unknown> = {
  $transaction: scopedTransaction,
  $queryRaw: (...args: unknown[]) =>
    new ScopedQuery(currentScope(), (db) => db.$queryRaw(...args)),
  $executeRaw: (...args: unknown[]) =>
    new ScopedQuery(currentScope(), (db) => db.$executeRaw(...args)),
  $connect: () =>
    Promise.all([clients.tenant.$connect(), clients.platform.$connect()]),
  $disconnect: () =>
    Promise.all([clients.tenant.$disconnect(), clients.platform.$disconnect()]),
};

const prisma = new Proxy(facade, {
  get: (target, property) => {
    if (typeof property !== "string") return undefined;
    if (property in target) return target[property];
    // Anything else starting with "$" (e.g. $queryRawUnsafe) is deliberately
    // not exposed: it would have to be reviewed for scoping first.
    if (property.startsWith("$") || property === "then") return undefined;
    return modelDelegate(property);
  },
}) as unknown as PrismaClient;

// ---------------------------------------------------------------------------
// Startup guard: RLS is silently ignored by superusers and BYPASSRLS roles, so
// refuse to run with a role setup that would not actually isolate clinics.
// ---------------------------------------------------------------------------
export async function assertDatabaseRoles(): Promise<void> {
  for (const [name, client] of Object.entries(clients)) {
    const [role] = await client.$queryRaw<
      {
        user: string;
        unsafe: boolean;
        tenant: boolean;
        platform: boolean;
      }[]
    >`
      SELECT current_user::text AS "user",
             (r.rolsuper OR r.rolbypassrls) AS "unsafe",
             pg_has_role(current_user, 'clinic_rls_tenant', 'MEMBER') AS "tenant",
             pg_has_role(current_user, 'clinic_rls_platform', 'MEMBER') AS "platform"
      FROM pg_roles r WHERE r.rolname = current_user
    `;

    const expected =
      name === "tenant"
        ? role.tenant && !role.platform
        : role.platform && !role.tenant;

    if (role.unsafe || !expected) {
      const variable =
        name === "tenant" ? "DATABASE_URL" : "PLATFORM_DATABASE_URL";
      throw new Error(
        `[Database] ${variable} connects as "${role.user}", which is not a safe ${name} role. ` +
          "It must not be a superuser or have BYPASSRLS, and must belong only to " +
          `clinic_rls_${name}. See docs/DATABASE-ISOLATION.md`
      );
    }
  }
}

export default prisma;
