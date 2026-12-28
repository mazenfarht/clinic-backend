// src/config/tenant-context.ts
//
// Which database access the current async call chain is allowed to use. The
// value lives in AsyncLocalStorage, so concurrent requests can never see each
// other's scope. It is applied to PostgreSQL by src/config/database.ts.
//
// Only server code calls these helpers, and only with identities it has already
// verified (a signed token, the database, or the clinic of a public URL).

import { AsyncLocalStorage } from "async_hooks";
import type { Prisma } from "@prisma/client";

export type DbScope =
  // Restricted role, one clinic.
  | { kind: "tenant"; clinicId: string; tx?: Prisma.TransactionClient }
  // Restricted role, may only read the one clinic that has this login slug.
  | { kind: "login"; slug: string; tx?: Prisma.TransactionClient }
  // Restricted role, may only read the one user row of a verified token, to
  // find out which clinic that user really belongs to.
  | { kind: "identity"; userId: string; tx?: Prisma.TransactionClient }
  // Separate database role with cross-clinic access.
  | { kind: "platform"; reason: string; tx?: Prisma.TransactionClient };

export const dbScope = new AsyncLocalStorage<DbScope>();

export class TenantContextMissingError extends Error {
  constructor() {
    super("Database access attempted without a tenant context");
    this.name = "TenantContextMissingError";
  }
}

export function runWithClinic<T>(clinicId: string, fn: () => T): T {
  if (typeof clinicId !== "string" || clinicId.length === 0) {
    throw new TenantContextMissingError();
  }
  return dbScope.run({ kind: "tenant", clinicId }, fn);
}

export function runWithLoginSlug<T>(slug: string, fn: () => T): T {
  return dbScope.run({ kind: "login", slug }, fn);
}

/**
 * The clinic a user belongs to according to the DATABASE (not the token's
 * clinic claim). `userId` must come from a signature-verified token.
 */
export function runWithUserIdentity<T>(userId: string, fn: () => T): T {
  return dbScope.run({ kind: "identity", userId }, fn);
}

/**
 * Cross-clinic access. Allowed callers: the platform-admin API (after
 * adminAuthMiddleware), admin login, system housekeeping and operator scripts.
 * `reason` names the caller so every use can be found and audited.
 */
export function runAsPlatform<T>(reason: string, fn: () => T): T {
  return dbScope.run({ kind: "platform", reason }, fn);
}
