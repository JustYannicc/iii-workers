import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { call, waitFor } from "iii-effect";

import {
  historyStatus,
  historySync,
  usageAccounts,
  usageOverview,
} from "../src/contracts.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
} from "../src/usage/calendar.ts";
import * as calendar from "../src/usage/calendar.ts";
import * as insights from "../ui/src/pool/summary-insights.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import { account, event, historyHarness } from "./history-fixtures.ts";

const hour = 3_600_000;
const day = 24 * hour;
const iso = (at: number) => new Date(at).toISOString();

await test("non-proxy auth indexes are hashed on ingest and remain unknown in the account view", async (context) => {
  const privateIndex = "example-account@example.com";
  const rows = [
    event(1, now - hour),
    { ...event(2, now - hour), auth_index: privateIndex, event_hash: "" },
    {
      ...event(3, now - hour),
      auth_index: ` ${privateIndex} `,
      event_hash: "",
    },
  ];
  const stub = historyHarness(context, { rows });
  const first = await stub.run(call(historySync, {}));
  assert.ok(first._tag === "Success");
  const db = new DatabaseSync(stub.path);
  try {
    const indexed = db
      .prepare("SELECT DISTINCT account FROM events ORDER BY account")
      .all();
    assert.deepEqual(indexed.map((row) => row.account).slice(0, 1), [account]);
    const hashed = indexed[1]?.account;
    assert.equal(indexed.length, 2);
    assert.ok(Schema.is(Schema.String)(hashed));
    assert.match(hashed, /^unknown:[0-9a-f]{64}$/u);
    assert.doesNotMatch(
      JSON.stringify(db.prepare("SELECT account FROM days").all()),
      /example-account/u
    );

    const view = await stub.run(
      call(usageAccounts, { from: iso(now - day), to: iso(now) })
    );
    assert.ok(view._tag === "Success");
    const unknown = view.success.groups.find(
      ({ accountDisplay }) => accountDisplay?.kind === "unknown"
    );
    assert.equal(unknown?.key.account, hashed);
    assert.equal(unknown?.buckets[0]?.requests, 2);
    assert.equal(
      view.success.groups.find(({ key }) => key.account === account)
        ?.accountDisplay?.kind,
      "current"
    );
    assert.doesNotMatch(
      JSON.stringify(
        db
          .prepare("SELECT account FROM events UNION SELECT account FROM days")
          .all()
      ),
      /example-account/u
    );

    const repeated = await stub.run(call(historySync, { reconcile: false }));
    assert.ok(repeated._tag === "Success");
    assert.equal(repeated.success.rowsAdded, 0);
  } finally {
    db.close();
  }
});

await test("a stale read repairs only days with backdated Manager Plus rows and waits a day to check again", async (context) => {
  const today = usageDay(now, "UTC");
  const oldDay = usageDayStart(addUsageDays(today, -12), "UTC");
  const sameDay = usageDayStart(addUsageDays(today, -8), "UTC");
  const rows = [event(1, oldDay + hour), event(2, sameDay + hour)];
  const stub = historyHarness(context, { rows });
  const initial = await stub.run(call(historySync, {}));
  assert.ok(initial._tag === "Success");
  assert.equal(stub.totals.length, 0);
  rows.push(event(3, oldDay + 2 * hour));
  const stale = () => {
    const db = new DatabaseSync(stub.path);
    db.exec("UPDATE progress SET attempted = 1, synced = 1");
    db.close();
  };
  const read = async (count: number) =>
    await stub.run(
      call(historyStatus, {}).pipe(
        Effect.andThen(
          waitFor(
            "the stale history sync",
            () =>
              stub.events.filter((entry) => entry.action === historySync.id)
                .length >= count
          )
        ),
        Effect.andThen(call(historyStatus, {}))
      )
    );
  const initialPages = stub.requests.length;
  stale();
  const repaired = await read(2);
  assert.ok(repaired._tag === "Success");
  assert.equal(repaired.success.rows, 3);
  assert.equal(
    stub.totals[0]?.from_ms,
    usageDayStart(addUsageDays(today, -35), "UTC")
  );
  assert.equal(stub.totals.at(-1)?.to_ms, usageDayStart(today, "UTC"));
  const repairPages = stub.requests.slice(initialPages);
  assert.deepEqual(
    repairPages
      .filter(({ from_ms }) => from_ms < sameDay)
      .map(({ from_ms }) => from_ms),
    [oldDay]
  );

  const repairsDone = stub.requests.length;
  stale();
  await read(3);
  assert.equal(stub.totals.length, 35);
  const recentPages = stub.requests.slice(repairsDone);
  assert.ok(recentPages.length > 0);
  assert.ok(recentPages.every(({ from_ms }) => from_ms > sameDay));
});

await test("noon compares equal calendar windows and suppresses deltas without coverage", async (context) => {
  const to = Date.parse("2025-02-14T12:00:00Z");
  const from = Date.parse("2025-02-08T00:00:00Z");
  const previousFrom = from - 7 * day;
  const previousTo = to - 7 * day;
  const rows = Array.from({ length: 14 * 24 }, (_, index) =>
    event(index + 1, previousFrom + index * hour)
  );
  const stub = historyHarness(context, { rows });
  const synced = await stub.run(call(historySync, {}));
  assert.equal(synced._tag, "Success");
  const overview = await stub.run(
    call(usageOverview, { from: iso(from), to: iso(to) })
  );
  assert.ok(overview._tag === "Success");
  assert.deepEqual(overview.success.previous, {
    from: iso(previousFrom),
    to: iso(previousTo),
  });
  assert.equal(overview.success.comparisonComplete, true);
  assert.equal(insights.comparisonDelta(overview.success, "requests"), 0);

  const incomplete = await stub.run(
    call(usageOverview, { from: iso(from - hour), to: iso(to) })
  );
  assert.ok(incomplete._tag === "Success");
  assert.equal(incomplete.success.comparisonComplete, false);
  assert.equal(insights.comparisonDelta(incomplete.success, "requests"), null);

  // Noon remains noon when the previous range crosses the spring clock change.
  assert.equal(
    iso(
      calendar.shiftUsageDays(
        Date.parse("2025-03-12T16:00:00Z"),
        -7,
        "America/New_York"
      )
    ),
    "2025-03-05T17:00:00.000Z"
  );
});
