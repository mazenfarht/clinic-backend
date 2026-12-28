-- Login roles used by the test suite. Run once per PostgreSQL server as a
-- superuser:  psql "$SUPERUSER_URL" -f tests/setup-test-db.sql
-- Test-only passwords. Never use these anywhere else.
SELECT 'CREATE ROLE clinic_rls_tenant NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_rls_tenant') \gexec
SELECT 'CREATE ROLE clinic_rls_platform NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_rls_platform') \gexec
SELECT 'CREATE ROLE clinic_test_app LOGIN PASSWORD ''clinic_test_app'' IN ROLE clinic_rls_tenant'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_test_app') \gexec
SELECT 'CREATE ROLE clinic_test_platform LOGIN PASSWORD ''clinic_test_platform'' IN ROLE clinic_rls_platform'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_test_platform') \gexec
