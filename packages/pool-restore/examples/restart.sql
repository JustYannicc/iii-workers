-- Run inside the telemetry query's transaction, immediately before COMMIT.
-- Capture this second result in protected memory alongside the first.
WITH writer AS (
  SELECT generation, encode(sha256(convert_to(pool, 'UTF8')), 'hex') AS "poolHash",
    encode(sha256(convert_to(to_jsonb(w)::text, 'UTF8')), 'hex') AS digest
  FROM :"gateway_schema".gateway_usage_writer AS w WHERE singleton
), progress AS (
  SELECT generation, first_bucket AS first, next_bucket AS next,
    encode(sha256(convert_to(to_jsonb(p)::text, 'UTF8')), 'hex') AS digest
  FROM :"gateway_schema".gateway_usage_progress AS p WHERE singleton
), ranges AS (
  SELECT generation, opening, first_bucket AS first, through_bucket AS through, finalized_at AS "finalizedAt",
    encode(sha256(convert_to(to_jsonb(r)::text, 'UTF8')), 'hex') AS digest
  FROM :"gateway_schema".gateway_usage_ranges AS r
), losses AS (
  SELECT bucket, generation, opening,
    encode(sha256(convert_to(to_jsonb(l)::text, 'UTF8')), 'hex') AS digest
  FROM :"usage_schema".ledger_usage_losses AS l
), admissions AS (
  SELECT encode(sha256(uuid_send(delivery)), 'hex') AS key, bucket,
    encode(sha256(convert_to(to_jsonb(a)::text, 'UTF8')), 'hex') AS digest
  FROM :"gateway_schema".gateway_usage_admissions AS a
)
SELECT jsonb_build_object(
  'counts', jsonb_build_object(
    'writers', (SELECT count(*) FROM :"gateway_schema".gateway_usage_writer),
    'cursors', (SELECT count(*) FROM :"gateway_schema".gateway_usage_progress),
    'ranges', (SELECT count(*) FROM :"gateway_schema".gateway_usage_ranges),
    'losses', (SELECT count(*) FROM :"usage_schema".ledger_usage_losses),
    'admissions', (SELECT count(*) FROM :"gateway_schema".gateway_usage_admissions)
  ),
  'writer', (SELECT to_jsonb(w) FROM writer AS w),
  'cursor', (SELECT to_jsonb(p) FROM progress AS p),
  'ranges', coalesce((SELECT jsonb_agg(r ORDER BY generation, first) FROM ranges AS r), '[]'::jsonb),
  'losses', coalesce((SELECT jsonb_agg(l ORDER BY bucket) FROM losses AS l), '[]'::jsonb),
  'admissions', coalesce((SELECT jsonb_agg(a ORDER BY key COLLATE "C") FROM admissions AS a), '[]'::jsonb)
) AS restart;
