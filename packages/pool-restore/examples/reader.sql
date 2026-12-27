-- Run as the trusted administrator in the isolated database. The role must
-- already exist with NOLOGIN. Include only installed tables, never views.
-- Without a superuser, that is the login with the grant from database.md.
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $reader$
DECLARE item record;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='pool_restore' AND NOT rolcanlogin) THEN
    RAISE EXCEPTION 'Disable the recovery login first';
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO pool_restore', current_database());
  FOR item IN
    SELECT n.nspname, c.relname, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE (c.relkind='r' AND (
      (n.nspname='public' AND c.relname IN (
        'pool_sampling_mode',
        'pool_leases','events_admin_outbox','gateway_route_state','gateway_policy_audit',
        'pool_account_audit','pool_admin_audit','gateway_usage_writer','gateway_outbox',
        'gateway_usage_stops','gateway_usage_takeovers','gateway_usage_progress','gateway_usage_ranges',
        'gateway_usage_admissions','ledger_usage_losses','ledger_attempts','ledger_intervals',
        'ledger_rates','ledger_tool_weeks','ledger_evidence','pool_tool_calendar','pool_tool_weeks',
        'watch_alias_scope','watch_readings','watch_grant_attempts','watch_grant_decisions','watch_grant_feed'))
      OR (n.nspname='pool_access' AND c.relname IN ('access_audit','access_directory','access_enrollment'))
      OR (n.nspname='pool_watch' AND c.relname IN (
        'watch_policy','watch_inventory_publication','watch_availability','watch_incidents',
        'watch_signal_state','watch_evaluation_clock','watch_outbox','watch_migrations','watch_delivery_gate'))))
    OR (c.relkind='S' AND n.nspname='pool_access' AND c.relname='access_audit_sequence_seq')
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO pool_restore',item.nspname);
    EXECUTE format('GRANT SELECT ON %s %I.%I TO pool_restore',
      CASE WHEN item.relkind='S' THEN 'SEQUENCE' ELSE 'TABLE' END, item.nspname, item.relname);
  END LOOP;
END
$reader$;
COMMIT;
