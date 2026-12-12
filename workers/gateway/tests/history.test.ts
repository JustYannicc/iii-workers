import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";

import { historyStatus, historySync, usageSeries } from "../src/contracts.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import {
  event,
  historyHarness,
  historyKey,
  managerUrl,
} from "./history-fixtures.ts";

const iso = (at: number) => new Date(at).toISOString();
const hour = 3_600_000;
const day = 24 * hour;
const midday = Math.floor(now / day) * day - 12 * hour;

await test("backfills keyset pages including rows at the same time, then imports late arrivals without double-counting", async (context) => {
  const older = now - 5 * day;
  const rows = [
    event(6, midday),
    event(5, midday),
    { ...event(4, midday), event_hash: "hash-5" },
    { ...event(3, midday - day), event_hash: "" },
    { ...event(2, midday - day), event_hash: "", request_id: "request-3" },
    event(1, older),
  ];
  const stub = historyHarness(context, { rows, pageSize: 2 });
  const first = await stub.run(call(historySync, {}));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.rowsAdded, 4);
  assert.ok(
    stub.requests.every(({ from_ms, to_ms }) => to_ms - from_ms <= day)
  );
  const newest = stub.requests.findIndex(
    ({ from_ms, to_ms }) => from_ms <= midday && midday < to_ms
  );
  assert.equal(stub.requests[newest + 1]?.include.events_page.before_id, 5);
  assert.ok(
    stub.requests.some(
      ({ from_ms, to_ms, include }) =>
        from_ms <= older &&
        older < to_ms &&
        include.events_page.before_ms === undefined
    )
  );
  const backfilled = await stub.run(call(historyStatus, {}));
  assert.ok(backfilled._tag === "Success");
  assert.equal(backfilled.success.firstAt, iso(older));
  assert.equal(backfilled.success.rows, 4);
  assert.equal(backfilled.success.importedRows, 4);
  assert.equal(backfilled.success.liveRows, 0);
  assert.equal(backfilled.success.sources[0]?.source, "CPA Manager Plus");
  assert.equal(
    backfilled.success.rowsByMonth?.reduce((sum, month) => sum + month.rows, 0),
    4
  );

  rows.push(event(7, now - hour), event(8, now - 1));
  const nextStart = stub.requests.length;
  const again = await stub.run(call(historySync, {}));
  assert.ok(again._tag === "Success");
  assert.equal(again.success.rowsAdded, 2);
  assert.ok((stub.requests[nextStart]?.from_ms ?? 0) > older);
  assert.equal(stub.priceRequests(), 1);
});

await test("resumes from a committed page after a failed call and worker restart", async (context) => {
  const rows = [event(3, midday), event(2, midday), event(1, midday - day)];
  const first = historyHarness(context, { rows, pageSize: 1 });
  first.control.fail = 503;
  first.control.failOn = 3;
  const failed = await first.run(call(historySync, {}));
  assert.ok(failed._tag === "Failure");
  const partial = await first.run(call(historyStatus, {}));
  assert.ok(partial._tag === "Success");
  assert.equal(partial.success.rows, 1);
  assert.equal(partial.success.lastImportAt, null);
  assert.match(partial.success.lastError ?? "", /HTTP 503/u);
  assert.doesNotMatch(
    JSON.stringify(failed),
    /example\.com|fixture-history-key/u
  );

  const restarted = historyHarness(context, {
    rows,
    path: first.path,
    pageSize: 1,
  });
  const resumed = await restarted.run(call(historySync, {}));
  assert.ok(resumed._tag === "Success");
  assert.equal(resumed.success.rowsAdded, 2);
  assert.equal(restarted.requests[0]?.include.events_page.before_id, 3);
  assert.equal(restarted.requests[0]?.include.events_page.before_ms, midday);
  const finished = await restarted.run(call(historyStatus, {}));
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.rows, 3);
  assert.equal(finished.success.lastError, null);
  assert.ok(finished.success.lastImportAt !== null);
  assert.equal(restarted.priceRequests(), 0);
});

await test("a refused admin key is remembered in memory and retried after restart", async (context) => {
  const rows = [event(1, now - hour)];
  const first = historyHarness(context, { rows });
  first.control.fail = 401;
  const oldFingerprint = createHash("sha256")
    .update(
      JSON.stringify([managerUrl, "secret://TEST_HISTORY_KEY", historyKey])
    )
    .digest("hex");
  const runs = await first.run(
    Effect.gen(function* attempts() {
      const failed = yield* Effect.result(call(historySync, {}));
      assert.equal(failed._tag, "Failure");
      assert.equal(first.requests.length, 1);
      const remembered = yield* Effect.result(call(historySync, {}));
      assert.equal(remembered._tag, "Failure");
      assert.equal(first.requests.length, 1);
      for (const file of [first.path, `${first.path}-wal`].filter(existsSync)) {
        const bytes = readFileSync(file);
        assert.ok(!bytes.includes(historyKey));
        assert.ok(!bytes.includes(oldFingerprint));
        assert.ok(!bytes.includes("refused TEXT"));
      }
      first.control.key = "rotated-fixture-key";
      first.control.fail = undefined;
      const rotated = yield* call(historySync, {});
      assert.equal(rotated.rowsAdded, 1);
    })
  );
  assert.equal(runs._tag, "Success");
  const restarted = historyHarness(context, { rows, path: first.path });
  const resumed = await restarted.run(call(historySync, {}));
  assert.equal(resumed._tag, "Success");
  assert.ok(restarted.requests.length > 0);
  const events = await first.eventsOf("gateway::history::sync");
  assert.doesNotMatch(
    JSON.stringify(events),
    /example\.com|fixture-history-key/u
  );
});

await test("starts after registration and coalesces stale reads without a timer", async (context) => {
  const rows = [event(1, now - hour)];
  const startup = historyHarness(context, { rows, start: true });
  const started = await startup.run(
    waitFor(
      "startup history records",
      () => startup.events.some((record) => record.action === historySync.id),
      { seen: () => startup.requests.length }
    )
  );
  assert.equal(started._tag, "Success");
  assert.ok(startup.requests.length > 0);

  const stub = historyHarness(context, { rows, path: startup.path });
  const recent = await stub.run(call(historyStatus, {}));
  assert.equal(recent._tag, "Success");
  assert.equal(stub.requests.length, 0);
  const db = new DatabaseSync(stub.path);
  db.exec("UPDATE progress SET synced = 1, attempted = 1");
  db.close();
  rows.push(event(2, now - 1));
  const result = await stub.run(
    Effect.all(
      [
        call(historyStatus, {}),
        call(usageSeries, { from: iso(now - day), to: iso(now) }),
      ],
      { concurrency: 2 }
    ).pipe(
      Effect.andThen(
        waitFor(
          "stale history records",
          () => stub.events.some((record) => record.action === historySync.id),
          { seen: () => stub.requests.length }
        )
      ),
      Effect.andThen(call(historyStatus, {}))
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(
    stub.events.filter(({ action }) => action === historySync.id).length,
    1
  );
  assert.equal(result.success.rows, 2);
});
