import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { graceMs, weekMs } from "../src/catalog.ts";
import { ToolReport } from "../src/report.ts";
import { createToolUsage } from "../src/server.ts";

const start = Date.parse("2024-12-30T00:00:00Z");
const sealed = start + weekMs + graceMs;
const week = "2024-12-30";
const jira = {
  week,
  connector: "jira",
  action: "get_issue",
  count: 2,
  failures: 1,
};
const unknown = { week, connector: "unknown", action: "unknown", count: 1 };
const people = ["subject-canary-a", "subject-canary-b", "subject-canary-c"];

const run = async <A>(
  program: Effect.Effect<A, unknown, SqlClient.SqlClient>
) => {
  const db = databaseInMemory();
  const layer = Layer.merge(Sql.layer(), db.layer).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(TestClock.layer())
  );
  const value = await Effect.runPromise(program.pipe(Effect.provide(layer)));
  assert.doesNotMatch(JSON.stringify(db.calls), /canary/u);
  return value;
};

test("intake rejects arbitrary strings, counts, foreign data and mixed batches atomically", async () => {
  await run(
    Effect.gen(function* validate() {
      yield* TestClock.setTime(start + graceMs);
      const usage = yield* createToolUsage(Effect.void, "pool");
      for (const bad of [
        null,
        {},
        [],
        [jira, jira],
        [{ ...jira, week: "2024-12-23" }],
        [{ ...jira, week: "2025-01-06" }],
        [{ ...jira, count: 0 }],
        [{ ...jira, count: 1.5 }],
        [{ ...jira, count: 1_000_001 }],
        [{ ...jira, failures: 3 }],
        [{ ...jira, failures: -1 }],
        [{ ...jira, failures: Number.NaN }],
        [{ ...jira, action: "search_merge_requests" }],
        [{ ...jira, connector: "unknown" }],
        [{ ...jira, connector: "canary" }],
        [jira, { ...unknown, model: "canary" }],
        [jira, { ...unknown, user: "canary" }],
        [jira, { ...unknown, arguments: "canary" }],
        [jira, { ...unknown, action: "canary" }],
      ]) {
        for (const caller of people) {
          assert.equal(yield* usage.accept(caller, bad), false);
        }
      }
      assert.equal(yield* usage.accept("", [jira]), false);
      yield* TestClock.setTime(sealed);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, null);
    })
  );
});

test("closed weeks survive replacement, expire, and never expose the open sample", async () => {
  await run(
    Effect.gen(function* persist() {
      yield* TestClock.setTime(sealed - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      for (const caller of people) {
        assert.equal(
          yield* usage.accept(caller, [jira, { ...unknown, failures: 0 }]),
          true
        );
        yield* usage.completed(
          caller,
          "iii_call",
          "gitlab::search::mrs",
          false
        );
      }
      assert.equal(
        (yield* usage.report()).weeks.some((w) => w.week === week),
        false
      );
      yield* TestClock.setTime(sealed);
      assert.equal(yield* usage.accept("late", [jira]), false);
      yield* usage.flush();
      const other = yield* createToolUsage(Effect.void, "other");
      assert.equal((yield* other.report()).weeks.at(-1)?.count, null);
      const replacement = yield* createToolUsage(Effect.void, "pool");
      const report = yield* replacement.report();
      assert.ok(Schema.is(ToolReport)(report));
      assert.deepEqual(report.weeks.at(-1), {
        week,
        count: 9,
        failures: 3,
        recognized: 6,
        actions: [
          { connector: "jira", action: "get_issue", count: 6, failures: 3 },
        ],
      });
      yield* TestClock.setTime(sealed + weekMs);
      assert.equal((yield* replacement.report()).weeks.at(-1)?.count, null);
      yield* TestClock.setTime(sealed + weekMs * 4);
      yield* replacement.flush();
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
    })
  );
});

test("two callers cannot qualify by repeating uploads or submitting high counts", async () => {
  await run(
    Effect.gen(function* suppress() {
      yield* TestClock.setTime(start);
      const usage = yield* createToolUsage(Effect.void, "pool");
      for (const caller of ["a", "b", "a", "b", "a", "b"]) {
        yield* usage.accept(caller, [{ ...jira, count: 1_000_000 }]);
      }
      yield* TestClock.setTime(sealed);
      const result = yield* usage.report();
      assert.deepEqual(result.weeks.at(-1), {
        week,
        count: null,
        failures: null,
        recognized: null,
        actions: [],
      });
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
    })
  );
});

test("one rare action or unnamed complement suppresses all slices and coverage", async () => {
  await Promise.all(
    [unknown, { ...jira, action: "search_issues", count: 5000 }].map(
      async (rare) => {
        await run(
          Effect.gen(function* suppress() {
            yield* TestClock.setTime(start);
            const usage = yield* createToolUsage(Effect.void, "pool");
            for (const caller of people) {
              yield* usage.accept(caller, [jira]);
            }
            yield* usage.accept("solo", [rare]);
            yield* TestClock.setTime(sealed);
            assert.deepEqual((yield* usage.report()).weeks.at(-1), {
              week,
              count: 6 + rare.count,
              failures: null,
              recognized: null,
              actions: [],
            });
          })
        );
      }
    )
  );
});

test("a rare unnamed outcome hides weekly failures but keeps a qualified action visible", async () => {
  await Promise.all(
    [0, 1].map(async (failures) => {
      await run(
        Effect.gen(function* suppress() {
          yield* TestClock.setTime(start);
          const usage = yield* createToolUsage(Effect.void, "pool");
          for (const caller of people) {
            yield* usage.accept(caller, [jira, { ...unknown, failures }]);
          }
          yield* usage.accept("solo", [{ ...unknown, failures: 1 - failures }]);
          yield* TestClock.setTime(sealed);
          assert.deepEqual((yield* usage.report()).weeks.at(-1), {
            week,
            count: 10,
            recognized: 6,
            failures: null,
            actions: [
              {
                connector: "jira",
                action: "get_issue",
                count: 6,
                failures: 3,
              },
            ],
          });
        })
      );
    })
  );
});

test.each([
  { other: unknown, partial: true },
  { other: unknown, partial: false },
  {
    other: { ...unknown, connector: "jira", action: "search_issues" },
    partial: true,
  },
  {
    other: { ...unknown, connector: "jira", action: "search_issues" },
    partial: false,
  },
])(
  "withheld outcomes for $other.action never change an independent action (partial=$partial)",
  async ({ other, partial }) => {
    const check = async (measured: number, failures: number) => {
      await run(
        Effect.gen(function* independent() {
          yield* TestClock.setTime(start);
          const usage = yield* createToolUsage(Effect.void, "pool");
          const first = partial ? other : { ...other, failures: 1 - failures };
          for (const [index, caller] of people.entries()) {
            const row = index === 2 ? { ...other, failures } : first;
            assert.equal(
              yield* usage.accept(caller, [
                { ...jira, failures: measured },
                row,
              ]),
              true
            );
          }
          yield* TestClock.setTime(sealed);
          const action = {
            connector: "jira",
            action: "get_issue",
            count: 6,
            failures: 3 * measured,
          };
          const named = other.connector === "jira";
          assert.deepEqual((yield* usage.report()).weeks.at(-1), {
            week,
            count: 9,
            failures: null,
            recognized: named ? 9 : 6,
            actions: named
              ? [
                  action,
                  {
                    connector: "jira",
                    action: "search_issues",
                    count: 3,
                    failures: null,
                  },
                ]
              : [action],
          });
        })
      );
    };
    await Promise.all([check(0, 0), check(0, 1), check(1, 0), check(1, 1)]);
  }
);

test("service contributes the resolved action, lost ownership refuses intake and release", async () => {
  await run(
    Effect.gen(function* ownership() {
      yield* TestClock.setTime(start);
      let active = true;
      const usage = yield* createToolUsage(
        Effect.suspend(() => (active ? Effect.void : Effect.fail("lost"))),
        "pool"
      );
      yield* Effect.forEach(
        people,
        (caller) =>
          usage.completed(caller, "iii_call", "gitlab::search::mrs", false),
        { concurrency: "unbounded" }
      );
      yield* usage.completed("direct", "get_issue", "jira::issues::get", false);
      active = false;
      assert.equal(yield* Effect.flip(usage.accept("stale", [jira])), "lost");
      yield* usage.completed("stale", "call", "jira::issues::get", false);
      yield* TestClock.setTime(sealed);
      assert.equal(yield* Effect.flip(usage.report()), "lost");
      active = true;
      const released = (yield* usage.report()).weeks.at(-1);
      assert.equal(released?.failures, 0);
      assert.deepEqual(released?.actions, [
        {
          connector: "gitlab",
          action: "search_merge_requests",
          count: 3,
          failures: 0,
        },
      ]);
    })
  );
});

test("success-only observations never make partial failure counts look complete", async () => {
  await run(
    Effect.gen(function* mixed() {
      yield* TestClock.setTime(start);
      const usage = yield* createToolUsage(Effect.void, "pool");
      for (const caller of people) {
        yield* usage.accept(caller, [jira]);
      }
      yield* usage.accept("extra", [
        { week, connector: "jira", action: "get_issue", count: 2 },
      ]);
      yield* TestClock.setTime(sealed);
      const report = (yield* usage.report()).weeks.at(-1);
      assert.equal(report?.count, 8);
      assert.equal(report?.failures, null);
      assert.equal(report?.actions[0]?.failures, null);
    })
  );
});
