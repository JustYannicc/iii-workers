import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { Effect, Fiber, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { asUnit, call, waitFor } from "iii-effect";
import { test } from "vitest";

import { historyStatus, historySync, usageOverview } from "../src/contracts.ts";
import { fetchHistory, HistoryFetchInput } from "../src/usage/history-fetch.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import { instance } from "./harness.ts";
import {
  event,
  historyHarness,
  historyKey,
  managerUrl,
} from "./history-fixtures.ts";

const hour = 3_600_000;
const day = 24 * hour;
const iso = (at: number) => new Date(at).toISOString();
const given = (url = managerUrl) =>
  Schema.decodeUnknownSync(HistoryFetchInput)({
    adminKey: historyKey,
    historyPagePauseMs: 0,
    instance: instance.name,
    requestSeconds: 15,
    timeZone: "UTC",
    url,
  });
type Stub = ReturnType<typeof historyHarness>;
const fetchOnce = (stub: Stub, url?: string) =>
  fetchHistory(given(url)).pipe(
    asUnit("test history fetch", {}),
    Effect.provide(stub.beside)
  );

test("one fetch with a key given once fills the file, and the gateway serves it without a key and asks for nothing", async (context) => {
  const rows = [
    event(3, now - hour),
    event(2, now - 2 * day),
    event(1, now - 9 * day),
  ];
  const stub = historyHarness(context, { adminKey: null, pageSize: 1, rows });
  const fetched = await stub.run(fetchOnce(stub));
  assert.ok(fetched._tag === "Success");
  assert.equal(fetched.success.rows, 3);
  const asked = stub.requests.length;

  const status = await stub.run(call(historyStatus, {}));
  assert.ok(status._tag === "Success");
  assert.equal(status.success.configured, true);
  assert.equal(status.success.rows, 3);
  assert.equal(status.success.firstAt, iso(now - 9 * day));
  assert.ok(Date.parse(status.success.endedAt ?? "") >= now);
  const usage = await stub.run(
    call(usageOverview, { from: iso(now - 10 * day), to: iso(now) })
  );
  assert.ok(usage._tag === "Success");

  // What the timer calls: upkeep and prices, and never the source.
  const synced = await stub.run(call(historySync, {}));
  assert.ok(synced._tag === "Success");
  assert.equal(synced.success.rowsAdded, 0);
  assert.equal(stub.requests.length, asked);
  for (const file of [stub.path, `${stub.path}-wal`].filter(existsSync)) {
    assert.ok(!readFileSync(file).includes(historyKey));
  }
});

test("a later fetch takes only what is new", async (context) => {
  const rows = [event(2, now - hour), event(1, now - 20 * day)];
  const stub = historyHarness(context, { adminKey: null, rows });
  const first = await stub.run(fetchOnce(stub));
  assert.equal(first._tag, "Success");
  const before = stub.requests.length;
  rows.push(event(3, now + 30 * day));
  stub.time.now = now + 31 * day;
  const again = await stub.run(fetchOnce(stub));
  assert.ok(again._tag === "Success");
  assert.equal(again.success.rows, 3);
  assert.ok(
    stub.requests.slice(before).every(({ from_ms }) => from_ms >= now - 5 * day)
  );
});

test("a source that is away for a while is waited for, and the fetch goes on where it stopped", async (context) => {
  const rows = [
    event(3, now - hour),
    event(2, now - 2 * hour),
    event(1, now - 3 * hour),
  ];
  const stub = historyHarness(context, { adminKey: null, pageSize: 1, rows });
  stub.control.fail = 503;
  stub.control.failOn = 2;
  const fetched = await stub.run(
    Effect.gen(function* awayAndBack() {
      const running = yield* Effect.forkChild(fetchOnce(stub));
      yield* waitFor("the refused request", () => stub.requests.length === 2);
      stub.control.fail = undefined;
      yield* TestClock.adjust("30 seconds");
      return yield* Fiber.join(running);
    })
  );
  assert.ok(fetched._tag === "Success");
  assert.equal(fetched.success.rows, 3);
  assert.equal(stub.requests[2]?.include.events_page.before_id, 3);
});

test("a refused key is asked with once, and no key goes to an address the machine does not allow", async (context) => {
  const stub = historyHarness(context, {
    adminKey: null,
    rows: [event(1, now - hour)],
  });
  const elsewhere = await stub.run(
    fetchOnce(stub, "https://elsewhere.example.com")
  );
  assert.ok(elsewhere._tag === "Failure");
  assert.equal(stub.requests.length, 0);
  stub.control.fail = 401;
  const refused = await stub.run(fetchOnce(stub));
  assert.ok(refused._tag === "Failure");
  assert.match(refused.failure.message, /refused the admin key/u);
  assert.ok(!refused.failure.message.includes(historyKey));
  assert.equal(stub.requests.length, 1);
});

test("the key stays redacted in what is decoded", () => {
  assert.ok(!JSON.stringify(given()).includes(historyKey));
  assert.equal(Redacted.value(given().adminKey), historyKey);
});
