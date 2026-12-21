-- Use only with a dedicated SCRAM login on an already isolated database.
-- Password expiry limits new connections if the operator is interrupted.
DO $window$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='pool_restore' AND NOT rolcanlogin) THEN
    RAISE EXCEPTION 'Expected a disabled recovery login';
  END IF;
  EXECUTE pg_catalog.format('ALTER ROLE pool_restore LOGIN VALID UNTIL %L',
    pg_catalog.clock_timestamp() + interval '10 minutes');
END
$window$;
