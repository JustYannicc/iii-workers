import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { Effect, Fiber, Layer, Redacted, Result, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import { historyStatus, historySync, usageOverview } from "../src/contracts.ts";
import { HistoryIdKey } from "../src/environment.ts";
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
const input = {
  adminKey: historyKey,
  historyMaxFileBytes: 1024 ** 3,
  historyRetentionDays: 400,
  instance: instance.name,
  requestSeconds: 15,
  timeZone: "UTC",
  url: managerUrl,
};
const decode = Schema.decodeUnknownResult(HistoryFetchInput, {
  onExcessProperty: "error",
});
const given = (changes: Partial<typeof input> = {}) =>
  Result.getOrThrow(decode({ ...input, ...changes }));
type Stub = ReturnType<typeof historyHarness>;
const fetchOnce = (stub: Stub, changes?: Partial<typeof input>) =>
  fetchHistory(given(changes)).pipe(Effect.provide(stub.beside));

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
    fetchOnce(stub, { url: "https://elsewhere.example.com" })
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

test("a full file ends the fetch, and nothing that was fetched is dropped for it", async (context) => {
  const rows = Array.from({ length: 6 }, (_, id) =>
    event(id + 1, now - (id + 1) * day)
  );
  const stub = historyHarness(context, { adminKey: null, pageSize: 1, rows });
  const roomy = await stub.run(fetchOnce(stub));
  assert.ok(roomy._tag === "Success");
  assert.equal(roomy.success.rows, 6);
  // Room for no page: a page may take 16 MiB.
  const full = await stub.run(
    fetchOnce(stub, { historyMaxFileBytes: 1024 * 1024 })
  );
  assert.ok(full._tag === "Failure");
  assert.match(full.failure.message, /has reached historyMaxFileBytes/u);
  const status = await stub.run(call(historyStatus, {}));
  assert.ok(status._tag === "Success");
  assert.equal(status.success.rows, 6);
  assert.equal(status.success.unfinished, undefined);
});

test("a first fetch that stops halfway is told as unfinished, up to when it asked", async (context) => {
  const rows = [event(2, now - hour), event(1, now - 9 * day)];
  const stub = historyHarness(context, { adminKey: null, pageSize: 1, rows });
  stub.control.fail = 404;
  stub.control.failOn = 2;
  const stopped = await stub.run(fetchOnce(stub));
  assert.ok(stopped._tag === "Failure");
  assert.match(stopped.failure.message, /HTTP 404/u);
  // Asked once: asking again mends nothing here.
  assert.equal(stub.requests.length, 2);
  const status = await stub.run(call(historyStatus, {}));
  assert.ok(status._tag === "Success");
  assert.equal(status.success.rows, 1);
  assert.equal(status.success.unfinished, true);
  assert.ok(Date.parse(status.success.endedAt ?? "") >= now);
  assert.match(status.success.lastError ?? "", /HTTP 404/u);
  // The gateway's own upkeep went well, so nothing is wrong any more.
  const upkeep = await stub.run(call(historySync, {}));
  assert.equal(upkeep._tag, "Success");
  const after = await stub.run(call(historyStatus, {}));
  assert.ok(after._tag === "Success");
  assert.equal(after.success.lastError, null);
});

test("a gateway with less room lets a fetch get through before it removes the oldest requests", async (context) => {
  const rows = [event(2, now - hour), event(1, now - 9 * day)];
  const stub = historyHarness(context, {
    adminKey: null,
    maxFileBytes: 1024,
    pageSize: 1,
    rows,
  });
  stub.control.fail = 404;
  stub.control.failOn = 2;
  const stopped = await stub.run(fetchOnce(stub));
  assert.equal(stopped._tag, "Failure");
  const during = await stub.run(call(historySync, {}));
  assert.equal(during._tag, "Success");
  stub.control.fail = undefined;
  const fetched = await stub.run(fetchOnce(stub));
  assert.ok(fetched._tag === "Success");
  assert.equal(fetched.success.rows, 2);
  // Now its own limit counts, which not even an empty file keeps here.
  const after = await stub.run(call(historySync, {}));
  assert.ok(after._tag === "Failure");
  assert.match(after.failure.message, /cannot fit/u);
});

test("a file that does not say whose key and time zone it has is left to the gateway", async (context) => {
  const stub = historyHarness(context, {
    adminKey: null,
    rows: [event(1, now - hour)],
  });
  const first = await stub.run(fetchOnce(stub));
  assert.equal(first._tag, "Success");
  const asked = stub.requests.length;
  const forget = (table: string) => {
    const db = new DatabaseSync(stub.path);
    db.exec(`DELETE FROM ${table}`);
    db.close();
  };
  forget("history_key");
  const early = await stub.run(fetchOnce(stub));
  assert.ok(early._tag === "Failure");
  assert.match(early.failure.message, /from an earlier version/u);
  // The gateway's upkeep marks it.
  const upkeep = await stub.run(call(historySync, {}));
  assert.equal(upkeep._tag, "Success");
  forget("history_zone");
  const zoneless = await stub.run(fetchOnce(stub));
  assert.ok(zoneless._tag === "Failure");
  assert.match(zoneless.failure.message, /being regrouped/u);
  assert.equal(stub.requests.length, asked);
});

test("another key for the ids, and another time zone, are refused before anything is asked or counted twice", async (context) => {
  const stub = historyHarness(context, {
    adminKey: null,
    rows: [event(1, now - hour)],
  });
  const first = await stub.run(fetchOnce(stub));
  assert.equal(first._tag, "Success");
  const asked = stub.requests.length;
  const otherZone = await stub.run(fetchOnce(stub, { timeZone: "Asia/Tokyo" }));
  assert.ok(otherZone._tag === "Failure");
  assert.match(otherZone.failure.message, /by UTC, not by Asia\/Tokyo/u);
  const otherKey = await stub.run(
    fetchHistory(given()).pipe(
      Effect.provide(
        Layer.merge(
          stub.beside,
          Layer.succeed(HistoryIdKey)(Redacted.make(Buffer.alloc(32, 2)))
        )
      )
    )
  );
  assert.ok(otherKey._tag === "Failure");
  assert.match(otherKey.failure.message, /written with another key/u);
  assert.equal(stub.requests.length, asked);
  const status = await stub.run(call(historyStatus, {}));
  assert.ok(status._tag === "Success");
  assert.equal(status.success.rows, 1);
});

test("the key stays redacted, and a missing, wrong or unknown field is refused", () => {
  assert.ok(!JSON.stringify(given()).includes(historyKey));
  assert.equal(Redacted.value(given().adminKey), historyKey);
  const { historyRetentionDays: _, ...without } = input;
  for (const wrong of [
    without,
    { ...input, timeZone: "Asia/Tokio" },
    { ...input, retentionDays: 400 },
    { ...input, adminKey: "" },
    { ...input, adminKey: "two\nlines" },
  ]) {
    assert.ok(Result.isFailure(decode(wrong)));
  }
});
