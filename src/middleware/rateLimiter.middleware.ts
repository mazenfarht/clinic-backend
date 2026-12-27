// src/middleware/rateLimiter.middleware.ts
//
// Rate limiting. Counters live in Redis (see ResilientStore), so every backend
// instance shares them. Three layers, from outermost to innermost:
//
//  1. IP address  - an abuse backstop for every request. Generous on purpose:
//                   a whole clinic can sit behind one public IP.
//  2. Account     - login (failed attempts per email) and refresh (per user).
//                   This is what stops password guessing, wherever it comes
//                   from, without one employee locking out their colleagues.
//  3. User/clinic - authenticated traffic, applied right after the access
//                   token is verified (see authMiddleware).

import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createHash } from "crypto";
import jwt from "jsonwebtoken";
import config from "../config";
import { ResilientStore } from "./rateLimit/resilientStore";

const limits = config.rateLimit;

interface LimiterOptions {
  /** Unique per limiter: separates the counters in Redis. */
  name: string;
  windowMs: number;
  limit: number;
  message: string;
  keyGenerator?: (req: Request) => string;
  /** Only count requests that end in an error status (failed logins). */
  countFailuresOnly?: boolean;
  extraSkip?: (req: Request) => boolean;
}

function build(options: LimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: options.message },
    store: new ResilientStore(options.name),
    keyGenerator:
      options.keyGenerator ?? ((req) => ipKeyGenerator(req.ip ?? "unknown")),
    skipSuccessfulRequests: options.countFailuresOnly ?? false,
    // The store handles Redis problems itself; this is the last safety net.
    passOnStoreError: true,
    skip: (req) =>
      !limits.enabled || (options.extraSkip ? options.extraSkip(req) : false),
  });
}

// ─── Key helpers ────────────────────────────────────────────────────────────

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

/** The normalized email of a login request, or null when there is none. */
function loginEmail(req: Request): string | null {
  const email = req.body?.email;

  return typeof email === "string" && email.trim() !== ""
    ? email.trim().toLowerCase()
    : null;
}

/**
 * One counter per account. The email is hashed so that no personal data is
 * stored in Redis. (Requests without an email are not counted here; the IP
 * limiter already covers them.)
 */
function loginAccountKey(req: Request): string {
  return `acct:${hashKey(loginEmail(req) ?? "")}`;
}

const refreshSubjects = new WeakMap<Request, string | null>();

/**
 * The user a refresh token belongs to, or null. The signature is verified, so
 * an attacker cannot spend another user's budget with a made-up token. Expired
 * and invalid tokens return null; they are only covered by the IP limiter.
 */
function refreshSubject(req: Request): string | null {
  if (refreshSubjects.has(req)) return refreshSubjects.get(req) ?? null;

  let subject: string | null = null;
  const token = req.body?.refreshToken;

  if (typeof token === "string" && token !== "") {
    try {
      const payload = jwt.verify(token, config.jwt.refreshSecret) as {
        sub?: unknown;
      };

      if (typeof payload.sub === "string") subject = payload.sub;
    } catch {
      // expired or invalid
    }
  }

  refreshSubjects.set(req, subject);
  return subject;
}

const refreshAccountKey = (req: Request): string =>
  `user:${refreshSubject(req) ?? ""}`;

// ─── Layer 1: per IP ────────────────────────────────────────────────────────

// The waiting-room TV polls every few seconds, so it gets its own, higher limit
// and is excluded from the global one.
const isWaitingScreen = (req: Request) =>
  req.path.startsWith("/api/v1/public/clinics/") &&
  req.path.endsWith("/waiting-screen");

/** Applied to every request (except the waiting-room screen). */
export const globalLimiter = build({
  name: "global-ip",
  windowMs: limits.windowMs,
  limit: limits.max,
  message: "Too many requests from this IP, please try again later.",
  extraSkip: isWaitingScreen,
});

// ─── Layer 2: authentication ────────────────────────────────────────────────

function createLoginLimiters(name: string): RequestHandler[] {
  return [
    // Every attempt from one IP. Protects against one machine trying many
    // accounts ("credential stuffing").
    build({
      name: `${name}-ip`,
      windowMs: limits.login.windowMs,
      limit: limits.login.ipMax,
      message: "Too many login attempts from this IP, please try again later.",
    }),
    // Failed attempts per account, from any IP. Protects against password
    // guessing. Successful logins are not counted, so colleagues signing in
    // from the same network never block each other.
    build({
      name: `${name}-account`,
      windowMs: limits.login.windowMs,
      limit: limits.login.accountMax,
      message:
        "Too many failed login attempts for this account, please try again later.",
      keyGenerator: loginAccountKey,
      countFailuresOnly: true,
      extraSkip: (req) => loginEmail(req) === null,
    }),
  ];
}

/** POST /auth/login */
export const loginLimiters = createLoginLimiters("login");

/** POST /admin/auth/login */
export const adminLoginLimiters = createLoginLimiters("admin-login");

/** POST /auth/refresh - its own policy, independent from login. */
export const refreshLimiters: RequestHandler[] = [
  build({
    name: "refresh-ip",
    windowMs: limits.refresh.windowMs,
    limit: limits.refresh.ipMax,
    message: "Too many token refresh requests from this IP, please try again later.",
  }),
  build({
    name: "refresh-account",
    windowMs: limits.refresh.windowMs,
    limit: limits.refresh.accountMax,
    message: "Too many token refresh requests for this account, please try again later.",
    keyGenerator: refreshAccountKey,
    extraSkip: (req) => refreshSubject(req) === null,
  }),
];

/** Admin password change: per IP. */
export const authLimiter = build({
  name: "admin-auth-ip",
  windowMs: 15 * 60 * 1000,
  limit: limits.adminAuthMax,
  message: "Too many authentication attempts, please try again in 15 minutes.",
});

// ─── Layer 3: authenticated users and clinics ───────────────────────────────

const userLimiter = build({
  name: "user",
  windowMs: limits.windowMs,
  limit: limits.userMax,
  message: "Too many requests from this account, please try again later.",
  keyGenerator: (req) => `user:${req.user?.sub ?? "unknown"}`,
});

const clinicLimiter = build({
  name: "clinic",
  windowMs: limits.windowMs,
  limit: limits.clinicMax,
  message: "Too many requests from this clinic, please try again later.",
  keyGenerator: (req) => `clinic:${req.user?.clinicId ?? "unknown"}`,
});

// authMiddleware can run twice for one request (a router mounted under another
// router that also authenticates). Count each request once.
const alreadyCounted = new WeakSet<Request>();

/**
 * Per-user then per-clinic limit. Call after `req.user` is set. The clinic
 * counter is only touched by requests the user limit let through, so one noisy
 * user cannot use up the whole clinic's budget.
 */
export function authenticatedRateLimit(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!limits.enabled || alreadyCounted.has(req)) {
    next();
    return;
  }

  alreadyCounted.add(req);

  userLimiter(req, res, (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }

    clinicLimiter(req, res, next);
  });
}

// ─── Public and admin endpoints ─────────────────────────────────────────────

/** Public patient lookup / register - blocks phone-number enumeration and spam. */
export const publicWriteLimiter = build({
  name: "public-write-ip",
  windowMs: 15 * 60 * 1000,
  limit: limits.publicWriteMax,
  message: "Too many requests, please try again later.",
});

/** Public waiting-room screen: one request per second per IP by default. */
export const waitingScreenLimiter = build({
  name: "waiting-screen-ip",
  windowMs: limits.waitingScreenWindowMs,
  limit: limits.waitingScreenMax,
  message: "Too many requests, please slow down the refresh rate.",
});

/** Admin actions that create or change accounts and credentials. */
export const adminWriteLimiter = build({
  name: "admin-write-ip",
  windowMs: 15 * 60 * 1000,
  limit: limits.adminWriteMax,
  message: "Too many admin requests, please try again later.",
});
