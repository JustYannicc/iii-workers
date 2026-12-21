import assert from "node:assert/strict";

import { layout } from "../src/restore/layout.ts";

// Mutate the fenced source before signing. An identical restore must
// never turn a later observation into trusted history.
export const checkCutoffs = async (
  source: (statement: string) => Promise<readonly object[]>,
  refuse: (reason: string) => void,
  fence: number
) => {
  const calendar = layout.get("public.pool_tool_calendar");
  assert.ok(calendar);
  // A Monday marker is valid from the preceding Monday, inclusive.
  const calendarRows =
    await source(`SELECT (${calendar.observed}) > cutoff AS later
    FROM (VALUES ('2026-12-28',1797811199999::bigint),('2026-12-28',1797811200000::bigint))
      AS samples(week,cutoff) ORDER BY cutoff`);
  assert.deepEqual(calendarRows, [{ later: true }, { later: false }]);
  await source("UPDATE pool_tool_calendar SET week=(week::date+7)::text");
  refuse("after_cutoff");
  await source("UPDATE pool_tool_calendar SET week=(week::date-7)::text");
  const availability = layout.get("pool_watch.watch_availability");
  assert.ok(availability);
  const minutes =
    await source(`SELECT (${availability.observed}) > cutoff AS later
    FROM (VALUES (60000,70000,false,90000),(60000,70000,true,119999),
      (60000,70000,true,120000)) AS samples(at_ms,checked_at,closed,cutoff)
    ORDER BY cutoff`);
  assert.deepEqual(minutes, [
    { later: false },
    { later: true },
    { later: false },
  ]);
  const minute = Math.floor(fence / 60_000) * 60_000;
  await source(`INSERT INTO pool_watch.watch_availability VALUES
    (${minute},false,${minute},true,2)`);
  refuse("after_cutoff");
  await source("UPDATE pool_watch.watch_availability SET closed=false");
  await source("UPDATE watch_grant_attempts SET updated_at=9000000000000");
  refuse("after_cutoff");
  await source("UPDATE watch_grant_attempts SET updated_at=1");
  await source(
    "INSERT INTO pool_account_audit(id,pool,generation,account,operation,started_at) VALUES (gen_random_uuid(),'example',1,'test','refresh',clock_timestamp()+interval '1 hour')"
  );
  refuse("after_cutoff");
  await source("DELETE FROM pool_account_audit");
  await source(`UPDATE gateway_route_state SET body=jsonb_set(body::jsonb,'{settled}',
    '[{"meter":null,"metered":false,"unit":"tokens","bucket":"test","amount":1,
       "provider":"test","observedAt":1,"settledAt":9000000000000,"resetAt":9000000000001}]')::text`);
  refuse("after_cutoff");
  await source(
    `UPDATE gateway_route_state SET body=jsonb_set(body::jsonb,'{settled,0,settledAt}','2')::text`
  );
  await source(
    `INSERT INTO watch_readings VALUES (1,'{"at":1,"routes":[{"observedAt":9000000000000}]}','fixture')`
  );
  refuse("after_cutoff");
  await source("DELETE FROM watch_readings WHERE at_ms=1");
  // Keep the original collector bytes for the successful restore. These
  // copies test the fence independently of the monitor's proof checks.
  assert.deepEqual(
    await source(`SELECT payload::jsonb->'v' AS version,
    jsonb_array_length(payload::jsonb->'routes') AS width FROM watch_readings`),
    [{ version: 2, width: 3 }]
  );
  const checkWatch = async (field: string) => {
    await source(`INSERT INTO watch_readings
      SELECT 1,jsonb_set(payload::jsonb,'{${field}}','9000000000000')::text,proof FROM watch_readings`);
    refuse(field === "v" ? "invalid_watch_capture" : "after_cutoff");
    await source("DELETE FROM watch_readings WHERE at_ms=1");
  };
  await checkWatch("routes,0,observedAt");
  await checkWatch("routes,1,observedAt");
  await checkWatch("routes,2,observedAt");
  await checkWatch("v");
  await source(`INSERT INTO pool_watch.watch_outbox
    (delivery_id,dedupe_key,kind,payload,available_at,created_at)
    VALUES ('test','test','digest','{"at":9000000000000}',1,1)`);
  refuse("after_cutoff");
  await source(`UPDATE pool_watch.watch_outbox SET status='claimed',
    payload='{"at":1}',failed_at=${fence - 1},available_at=${fence + 60_000},
    attempts=2,lease_owner='test',lease_until=${fence + 120_000}`);
  refuse("after_cutoff");
  await source(`UPDATE pool_watch.watch_outbox SET status='pending',
    lease_owner=NULL,lease_until=NULL,attempts=1`);
  await source(`INSERT INTO pool_watch.watch_policy VALUES (1,jsonb_build_object(
    'json','{"prices":[{"priceAsOf":9000000000000}]}','proof','test')::text)`);
  refuse("after_cutoff");
  await source("DELETE FROM pool_watch.watch_policy");
  await source(`INSERT INTO ledger_evidence VALUES (repeat('a',64),2,1,'test',
    '{"cutoff":{"capturedAtMs":2},"payload":{"telemetry":{"seals":[{"bucket":9000000000000}]}}}','test')`);
  refuse("after_cutoff");
  await source("DELETE FROM ledger_evidence");
  await source(`INSERT INTO pool_tool_weeks SELECT pool,week,
    jsonb_build_object('version',2,'report',jsonb_build_object('week',week))::text FROM pool_tool_calendar`);
  refuse("after_cutoff");
  await source("DELETE FROM pool_tool_weeks");
  await source(`INSERT INTO ledger_tool_weeks SELECT (week::date-21)::text,
    jsonb_build_object('week',(week::date-21)::text)::text,
    extract(epoch FROM (week::date-13)::timestamp)*1000-1 FROM pool_tool_calendar`);
  refuse("incomplete_read");
  await source("DELETE FROM ledger_tool_weeks");
};
