// The rate-limit policies with per-process (in-memory) counters. This is what a
// single instance without Redis uses, and it always runs: no Redis needed.

import { defineCoreRateLimitSuite } from "../helpers/rateLimitScenarios";

defineCoreRateLimitSuite("in-memory store", { REDIS_URL: "" });
