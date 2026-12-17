-- PostgreSQL, one pool per database. Capture this single protected result in
-- memory. Use trusted schema names and a separate read-only recovery role.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
SELECT json_build_object(
  'databaseTimeMs', floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint,
  'snapshot', json_build_object(
    'counts', json_build_object(
      'audit', (SELECT count(*) FROM :"access_schema".access_audit),
      'enrollment', (SELECT count(*) FROM :"access_schema".access_enrollment),
      'outbox', (SELECT count(*) FROM :"events_schema".events_admin_outbox)
    ),
    'directory', (SELECT json_build_object(
      'issuer', issuer, 'fingerprint', fingerprint, 'document', document
    ) FROM :"access_schema".access_directory),
    'lastSequence', (SELECT last_value FROM :"access_schema".access_audit_sequence_seq WHERE is_called),
    'audit', (SELECT json_agg(json_build_object(
      'sequence', sequence, 'atMs', at_ms, 'actor', actor, 'action', action, 'target', target
    ) ORDER BY sequence) FROM :"access_schema".access_audit),
    'enrollment', (SELECT json_agg(json_build_object(
      'team', team, 'atMs', at_ms, 'enrolled', enrolled
    ) ORDER BY team COLLATE "C", at_ms) FROM :"access_schema".access_enrollment),
    'lease', (SELECT json_build_object(
      'pool', pool, 'owner', owner, 'generation', generation,
      'expiresAtUs', (extract(epoch FROM expires_at) * 1000000)::bigint
    ) FROM :"lease_schema".pool_leases),
    'outbox', (SELECT coalesce(json_agg(json_build_object(
      'delivery', delivery, 'operation', operation, 'outcome', outcome, 'attempts', attempts,
      'occurredAtUs', (extract(epoch FROM occurred_at) * 1000000)::bigint,
      'retryAtUs', (extract(epoch FROM retry_at) * 1000000)::bigint
    ) ORDER BY delivery), '[]'::json) FROM :"events_schema".events_admin_outbox)
  )
);
COMMIT;
