import assert from "node:assert/strict";

import { Clock, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { afterEach, test, vi } from "vitest";

import { createCollector } from "../src/collector.ts";
import type { Usage } from "../src/collector.ts";

const week = "2026-01-05";
const start = Date.parse(week);
const closed = Date.parse("2026-01-13");
const proof = [1, "a".repeat(64)] as const;
const row = {
  week,
  connector: "jira",
  action: "get_issue",
  count: 2,
  failures: 1,
};
const people = ["first", "second", "third"];
const example = async (
  extra: (usage: Usage) => Effect.Effect<void, unknown, SqlClient.SqlClient>
) => {
  const db = databaseInMemory();
  const layer = Layer.merge(Sql.layer(), db.layer).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(TestClock.layer())
  );
  return await Effect.runPromise(
    Effect.gen(function* compare() {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(start - 1);
      const collector = yield* createCollector(
        Clock.currentTimeMillis,
        Effect.void,
        "pool"
      );
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* collector.prepare();
        const reservation = collector.hold();
        assert.equal(yield* reservation.accept(caller, [row], ...proof), true);
        reservation.release();
      }
      yield* collector.prepare();
      yield* extra(collector);
      yield* TestClock.setTime(closed);
      const report = yield* collector.report();
      const stored = yield* sql`SELECT * FROM pool_tool_weeks`;
      assert.equal(stored.length, 1);
      return { report, stored };
    }).pipe(Effect.provide(layer))
  );
};

afterEach(() => {
  vi.useRealTimers();
});

test.each([
  "invalidated",
  "malformed",
  "expired",
  "no reply",
  "unverified",
  "new revision",
  "new history",
])(
  "a fourth claim leaves identical stored and reported bytes when %s",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const control = await example(() => Effect.void);
    const changed = await example((usage) =>
      Effect.gen(function* add() {
        const held = usage.hold();
        if (reason === "no reply") {
          held.invalidate();
          return;
        }
        const revision = reason === "new revision" ? 2 : 1;
        const history = reason === "new history" ? "b".repeat(64) : proof[1];
        const body = reason === "malformed" ? [row, row] : [row];
        const accepted = yield* held.accept(
          "fourth",
          body,
          revision,
          reason === "unverified" ? undefined : history
        );
        assert.equal(accepted, reason !== "malformed");
        if (reason === "expired") {
          vi.advanceTimersByTime(5001);
          return;
        }
        if (reason === "invalidated" || !accepted) {
          held.invalidate();
        }
        held.release();
        held.release();
      })
    );
    assert.equal(control.report.weeks.at(-1)?.count, 6);
    assert.equal(JSON.stringify(changed), JSON.stringify(control));
  }
);

test("one reservation can never count a second time", async () => {
  const result = await example((usage) =>
    Effect.gen(function* addOnce() {
      const reservation = usage.hold();
      const accept = reservation.accept("fourth", [row], ...proof);
      assert.equal(yield* accept, true);
      assert.equal(yield* Effect.isFailure(accept), true);
      reservation.release();
      reservation.release();
      assert.equal(yield* Effect.isFailure(accept), true);
    })
  );
  assert.equal(result.report.weeks.at(-1)?.count, 8);
});

test("a full collector refuses another reservation and expiry frees all its slots", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const result = await example((usage) =>
    Effect.gen(function* fill() {
      for (let i = 0; i < 32; i += 1) {
        const held = usage.hold();
        assert.equal(yield* held.accept("fourth", [row], ...proof), true);
      }
      assert.throws(usage.hold, /busy/u);
      vi.advanceTimersByTime(5001);
      for (let i = 0; i < 32; i += 1) {
        usage.hold().invalidate();
      }
    })
  );
  assert.equal(result.report.weeks.at(-1)?.count, 6);
});

test("a delayed timer cannot hold a release or occupy expired slots", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const result = await example((usage) =>
    Effect.gen(function* expire() {
      const held = usage.hold();
      assert.equal(yield* held.accept("fourth", [row], ...proof), true);
      vi.advanceTimersByTime(5000);
      yield* TestClock.setTime(closed);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      held.release();
      for (let i = 0; i < 32; i += 1) {
        usage.hold();
      }
      vi.advanceTimersByTime(5000);
      usage.hold().invalidate();
      vi.advanceTimersByTime(5000);
    })
  );
  assert.equal(result.report.weeks.at(-1)?.count, 6);
});

const openCollector = () =>
  createCollector(Clock.currentTimeMillis, Effect.void, "pool");

const afterRewind = async (upload: boolean) => {
  const layer = Layer.merge(Sql.layer(), databaseInMemory().layer).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(TestClock.layer())
  );
  return await Effect.runPromise(
    Effect.gen(function* rewind() {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(start - 1);
      const first = yield* openCollector();
      yield* TestClock.setTime(start);
      if (upload) {
        yield* first.prepare();
        first.hold().release();
      } else {
        yield* first.flush();
      }
      yield* TestClock.setTime(start - 1);
      const replacement = yield* openCollector();
      const marker = yield* sql`SELECT week FROM pool_tool_calendar`;
      yield* TestClock.setTime(closed);
      for (const caller of people) {
        yield* replacement.accept(
          caller,
          [{ ...row, week: "2026-01-12" }],
          ...proof
        );
      }
      yield* TestClock.setTime(Date.parse("2026-01-20"));
      const report = yield* replacement.report();
      return {
        marker,
        report,
        rows: yield* sql`SELECT * FROM pool_tool_weeks`,
      };
    }).pipe(Effect.provide(layer))
  );
};

test("a refused claim and an idle flush protect the same weeks after rewind", async () => {
  const idle = await afterRewind(false);
  assert.deepEqual(idle.marker, [{ week: "2026-01-12" }]);
  assert.deepEqual(idle.rows, []);
  assert.deepEqual(await afterRewind(true), idle);
});
