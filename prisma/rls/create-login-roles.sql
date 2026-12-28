-- One-time setup, run by a database administrator (needs CREATEROLE).
-- Creates the two login users the application connects as.
--   psql "$ADMIN_URL" -v ON_ERROR_STOP=1 \
--        -v app_password='...' -v platform_password='...' \
--        -f prisma/rls/create-login-roles.sql
SELECT 'CREATE ROLE clinic_rls_tenant NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_rls_tenant') \gexec
SELECT 'CREATE ROLE clinic_rls_platform NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_rls_platform') \gexec

CREATE ROLE clinic_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
  PASSWORD :'app_password' IN ROLE clinic_rls_tenant;
CREATE ROLE clinic_platform_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS
  PASSWORD :'platform_password' IN ROLE clinic_rls_platform;
