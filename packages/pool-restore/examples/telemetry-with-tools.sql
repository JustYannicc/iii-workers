-- Capture the single result in memory. Use trusted psql schema variables.
-- The recovery role must see every row in these five base tables.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
WITH deliveries AS (
  SELECT encode(sha256(uuid_send(delivery)), 'hex') AS key, bucket,
    CASE WHEN ready THEN 'ready' ELSE 'pending' END AS state,
    encode(sha256(convert_to(to_jsonb(o)::text, 'UTF8')), 'hex') AS digest
  FROM :"gateway_schema".gateway_outbox AS o
  UNION ALL
  SELECT encode(sha256(uuid_send(delivery)), 'hex'), bucket, 'recorded',
    encode(sha256(convert_to(to_jsonb(a)::text, 'UTF8')), 'hex')
  FROM :"usage_schema".ledger_attempts AS a
), seals AS (
  SELECT bucket, encode(sha256(convert_to(to_jsonb(i)::text, 'UTF8')), 'hex') AS digest
  FROM :"usage_schema".ledger_intervals AS i
), rates AS (
  SELECT retrieved, encode(sha256(convert_to(to_jsonb(p)::text, 'UTF8')), 'hex') AS digest
  FROM :"usage_schema".ledger_rates AS p
), weeks AS (
  SELECT week, recorded_at AS "recordedAt",
    encode(sha256(convert_to(to_jsonb(w)::text, 'UTF8')), 'hex') AS digest
  FROM :"usage_schema".ledger_tool_weeks AS w
)
SELECT jsonb_build_object(
  'leasePresent', EXISTS (SELECT 1 FROM pg_class WHERE relname = 'pool_leases'),
  'readOnly', current_setting('transaction_read_only') = 'on'
    AND current_setting('transaction_isolation') = 'repeatable read',
  'telemetry', jsonb_build_object(
    'counts', jsonb_build_object(
      'outbox', (SELECT count(*) FROM :"gateway_schema".gateway_outbox),
      'attempts', (SELECT count(*) FROM :"usage_schema".ledger_attempts),
      'seals', (SELECT count(*) FROM :"usage_schema".ledger_intervals),
      'rates', (SELECT count(*) FROM :"usage_schema".ledger_rates)
    ),
    'toolWeeks', jsonb_build_object(
      'count', (SELECT count(*) FROM :"usage_schema".ledger_tool_weeks),
      'rows', coalesce((SELECT jsonb_agg(w ORDER BY week COLLATE "C") FROM weeks AS w), '[]'::jsonb)
    ),
    'deliveries', coalesce((SELECT jsonb_agg(d ORDER BY key COLLATE "C") FROM deliveries AS d), '[]'::jsonb),
    'seals', coalesce((SELECT jsonb_agg(s ORDER BY bucket) FROM seals AS s), '[]'::jsonb),
    'rates', coalesce((SELECT jsonb_agg(p ORDER BY retrieved) FROM rates AS p), '[]'::jsonb)
  )
);
COMMIT;
