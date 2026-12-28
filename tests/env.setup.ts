process.env.NODE_ENV = "test";

// Three connections to the SAME test database (see tests/setup-test-db.sql):
//   DATABASE_URL           restricted clinic role - what the app uses, RLS applies
//   PLATFORM_DATABASE_URL  platform role - what the app uses for admin work
//   TEST_OWNER_DATABASE_URL  superuser/owner - fixtures and clean-up only
// Always overwritten so a test run can never pick up a real database from .env;
// override with the TEST_* variables.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://clinic_test_app:clinic_test_app@localhost:5432/clinic_test_db?schema=public";

process.env.PLATFORM_DATABASE_URL =
  process.env.TEST_PLATFORM_DATABASE_URL ??
  "postgresql://clinic_test_platform:clinic_test_platform@localhost:5432/clinic_test_db?schema=public";

process.env.TEST_OWNER_DATABASE_URL ??=
  "postgresql://clinic:mazen%401710@localhost:5432/clinic_test_db?schema=public";

process.env.JWT_SECRET =
  "test-jwt-secret-key-for-automated-tests-only-0123456789";

process.env.JWT_REFRESH_SECRET =
  "test-jwt-refresh-secret-key-for-automated-tests-only-9876543210";

process.env.ADMIN_JWT_SECRET =
  "test-admin-jwt-secret-key-for-automated-tests-only-abcdef0123";

process.env.JWT_EXPIRES_IN = "15m";
process.env.JWT_REFRESH_EXPIRES_IN = "7d";
process.env.BCRYPT_SALT_ROUNDS = "4";
process.env.CORS_ORIGIN = "http://localhost:3000";
process.env.RATE_LIMIT_MAX = "100000";
