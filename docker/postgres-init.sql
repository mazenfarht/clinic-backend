-- LOCAL DEVELOPMENT ONLY (docker compose). Runs once, on an empty data volume.
-- For an existing volume or a real server use prisma/rls/create-login-roles.sql.
CREATE ROLE clinic_rls_tenant NOLOGIN;
CREATE ROLE clinic_rls_platform NOLOGIN;
CREATE ROLE clinic_app LOGIN PASSWORD 'clinic_app' IN ROLE clinic_rls_tenant;
CREATE ROLE clinic_platform_app LOGIN PASSWORD 'clinic_platform' IN ROLE clinic_rls_platform;
