import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call, waitFor } from "iii-effect";

import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../src/contracts.ts";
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

const waitForAlarm = (at: number) =>
  TestClock.testClockWith((clock) =>
    waitFor(`a history timer at ${at}`, () =>
      clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at)
    )
  );

await test("the worker syncs at startup and rearms its stale timer after each run", async (context) => {
  const rows = [event(1, now - hour)];
  const stub = historyHarness(context, { rows, start: true, staleMinutes: 1 });
  const firstAlarm = now + 60_000;
  const result = await stub.run(
    Effect.gen(function* checkSchedule() {
      yield* waitForAlarm(firstAlarm);
      assert.equal((yield* call(historyStatus, {})).rows, 1);
      rows.push(event(2, now - 1));
      yield* TestClock.setTime(firstAlarm - 1);
      assert.equal((yield* call(historyStatus, {})).rows, 1);
      yield* TestClock.setTime(firstAlarm);
      yield* waitForAlarm(firstAlarm + 60_000);
      assert.equal((yield* call(historyStatus, {})).rows, 2);
    })
  );
  assert.equal(result._tag, "Success");
});

await test("all usage reads leave a missing history file absent and a stale file unchanged", async (context) => {
  const rows = [event(1, now - hour)];
  const stub = historyHarness(context, { rows });
  const range = { from: iso(now - day), to: iso(now) };
  const reads = Effect.all([
    call(historyStatus, {}),
    call(usageOverview, range),
    call(usageSeries, range),
    call(usageForecast, range),
    call(usageAccounts, range),
  ]);
  const empty = await stub.run(reads);
  assert.equal(empty._tag, "Success");
  assert.equal(existsSync(stub.path), false);
  assert.equal(stub.requests.length, 0);
  assert.equal(stub.priceRequests(), 0);

  const initial = await stub.run(call(historySync, {}));
  assert.equal(initial._tag, "Success");
  const db = new DatabaseSync(stub.path);
  db.exec("UPDATE progress SET synced = 1, attempted = 1");
  db.close();
  const before = readFileSync(stub.path);
  const changed = historyHarness(context, {
    rows,
    path: stub.path,
    timeZone: "America/New_York",
  });
  const result = await changed.run(reads);
  assert.ok(result._tag === "Success");
  assert.equal(result.success[0].timezone, "UTC");
  assert.equal(changed.requests.length, 0);
  assert.equal(changed.priceRequests(), 0);
  assert.deepEqual(readFileSync(stub.path), before);
});

await test("the importer waits on the Effect clock between history pages", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - 2), event(2, now - 1)],
    pageSize: 1,
    pagePauseMs: 250,
    retentionDays: 1,
  });
  const result = await stub.run(
    Effect.gen(function* pagePause() {
      const sync = yield* call(historySync, {}).pipe(Effect.forkChild);
      yield* waitForAlarm(now + 250);
      const sent = stub.requests.length;
      yield* TestClock.adjust(249);
      assert.equal(stub.requests.length, sent);
      yield* TestClock.adjust(1);
      yield* waitForAlarm(now + 500);
      yield* TestClock.adjust(250);
      return yield* Fiber.join(sync);
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.rowsAdded, 2);
});

await test("sync bounds its import and prunes events, day totals and hour totals to the retention window", async (context) => {
  const rows = [event(1, now - 2 * day), event(2, now - 1)];
  const original = historyHarness(context, { rows });
  const initial = await original.run(call(historySync, {}));
  assert.equal(initial._tag, "Success");
  const kept = historyHarness(context, {
    rows,
    path: original.path,
    retentionDays: 1,
  });
  const result = await kept.run(
    call(historySync, {}).pipe(Effect.andThen(call(historyStatus, {})))
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.rows, 1);
  assert.equal(result.success.firstAt, iso(now - 1));
  assert.ok(kept.requests.every(({ from_ms }) => from_ms >= now - day));
  const db = new DatabaseSync(kept.path, { readOnly: true });
  try {
    assert.equal(
      db.prepare("SELECT count(*) AS total FROM events").get()?.total,
      1
    );
    assert.equal(
      db.prepare("SELECT sum(requests) AS total FROM days").get()?.total,
      1
    );
    assert.equal(
      db.prepare("SELECT sum(requests) AS total FROM hours").get()?.total,
      1
    );
  } finally {
    db.close();
  }
});
