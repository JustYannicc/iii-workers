import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { graceMs, weekMs } from "../src/catalog.ts";
import { createCollector } from "../src/collector.ts";
import { ToolReport } from "../src/report.ts";

const createToolUsage = (check: Effect.Effect<void, unknown>, pool: string) =>
  createCollector(Clock.currentTimeMillis, check, pool);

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
const proof = [8_123_921, "c".repeat(64)] as const;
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
  assert.doesNotMatch(
    JSON.stringify(db.calls),
    /canary|8123921|directoryRevision|directoryHistory|c{64}/u
  );
  return value;
};

test("intake rejects arbitrary strings, counts, foreign data and mixed batches atomically", async () => {
  await run(
    Effect.gen(function* validate() {
      yield* TestClock.setTime(start + graceMs);
      const resume = yield* Clock.currentTimeMillis;
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(resume);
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
          assert.equal(yield* usage.accept(caller, bad, ...proof), false);
        }
      }
      assert.equal(yield* usage.accept("", [jira], ...proof), false);
      yield* TestClock.setTime(sealed);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, null);
    })
  );
});

test("closed weeks are withheld after replacement, expire, and never expose the open sample", async () => {
  await run(
    Effect.gen(function* persist() {
      yield* TestClock.setTime(sealed - 1);
      const resume = yield* Clock.currentTimeMillis;
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(resume);
      for (const caller of people) {
        assert.equal(
          yield* usage.accept(
            caller,
            [jira, { ...unknown, failures: 0 }],
            ...proof
          ),
          true
        );
        yield* usage.completed(
          caller,
          "iii_call",
          "gitlab::search::mrs",
          false,
          ...proof
        );
      }
      assert.equal(
        (yield* usage.report()).weeks.some((w) => w.week === week),
        false
      );
      yield* TestClock.setTime(sealed);
      assert.equal(yield* usage.accept("late", [jira], ...proof), false);
      yield* usage.flush();
      const other = yield* createToolUsage(Effect.void, "other");
      assert.equal((yield* other.report()).weeks.at(-1)?.count, null);
      const replacement = yield* createToolUsage(Effect.void, "pool");
      const before = yield* SqlClient.SqlClient.use(
        (db) => db`SELECT * FROM pool_tool_weeks`
      );
      assert.equal(before.length, 1);
      assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
      assert.deepEqual(
        yield* SqlClient.SqlClient.use(
          (db) => db`SELECT * FROM pool_tool_weeks`
        ),
        before
      );
      const report = yield* usage.report();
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
      const resume = yield* Clock.currentTimeMillis;
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(resume);
      for (const caller of ["a", "b", "a", "b", "a", "b"]) {
        yield* usage.accept(caller, [{ ...jira, count: 1_000_000 }], ...proof);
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
            const resume = yield* Clock.currentTimeMillis;
            yield* TestClock.setTime(start - 1);
            const usage = yield* createToolUsage(Effect.void, "pool");
            yield* TestClock.setTime(resume);
            for (const caller of people) {
              yield* usage.accept(caller, [jira], ...proof);
            }
            yield* usage.accept("solo", [rare], ...proof);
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
          const resume = yield* Clock.currentTimeMillis;
          yield* TestClock.setTime(start - 1);
          const usage = yield* createToolUsage(Effect.void, "pool");
          yield* TestClock.setTime(resume);
          for (const caller of people) {
            yield* usage.accept(
              caller,
              [jira, { ...unknown, failures }],
              ...proof
            );
          }
          yield* usage.accept(
            "solo",
            [{ ...unknown, failures: 1 - failures }],
            ...proof
          );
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
          const resume = yield* Clock.currentTimeMillis;
          yield* TestClock.setTime(start - 1);
          const usage = yield* createToolUsage(Effect.void, "pool");
          yield* TestClock.setTime(resume);
          const first = partial ? other : { ...other, failures: 1 - failures };
          for (const [index, caller] of people.entries()) {
            const row = index === 2 ? { ...other, failures } : first;
            assert.equal(
              yield* usage.accept(
                caller,
                [{ ...jira, failures: measured }, row],
                ...proof
              ),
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
      const resume = yield* Clock.currentTimeMillis;
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(
        Effect.suspend(() => (active ? Effect.void : Effect.fail("lost"))),
        "pool"
      );
      const healthy = yield* createToolUsage(Effect.void, "healthy");
      yield* TestClock.setTime(resume);
      for (const caller of people) {
        yield* healthy.completed(
          caller,
          "iii_call",
          "gitlab::search::mrs",
          false,
          ...proof
        );
      }
      yield* Effect.forEach(
        people,
        (caller) =>
          usage.completed(
            caller,
            "iii_call",
            "gitlab::search::mrs",
            false,
            ...proof
          ),
        { concurrency: "unbounded" }
      );
      yield* usage.completed(
        "direct",
        "get_issue",
        "jira::issues::get",
        false,
        ...proof
      );
      active = false;
      assert.equal(
        yield* Effect.flip(usage.accept("stale", [jira], ...proof)),
        "lost"
      );
      yield* usage.completed(
        "stale",
        "call",
        "jira::issues::get",
        false,
        ...proof
      );
      yield* TestClock.setTime(sealed);
      assert.equal(yield* Effect.flip(usage.report()), "lost");
      active = true;
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      const released = (yield* healthy.report()).weeks.at(-1);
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
      const resume = yield* Clock.currentTimeMillis;
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(resume);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* usage.accept(
        "extra",
        [{ week, connector: "jira", action: "get_issue", count: 2 }],
        ...proof
      );
      yield* TestClock.setTime(sealed);
      const report = (yield* usage.report()).weeks.at(-1);
      assert.equal(report?.count, 8);
      assert.equal(report?.failures, null);
      assert.equal(report?.actions[0]?.failures, null);
    })
  );
});

const withheld = {
  week,
  count: null,
  failures: null,
  recognized: null,
  actions: [],
};
const another = "d".repeat(64);
const invalidEvidence: readonly (readonly [
  number | undefined,
  string | undefined,
])[] = [
  [undefined, undefined],
  [undefined, proof[1]],
  [proof[0], undefined],
  [-1, proof[1]],
  [1.5, proof[1]],
  [Number.MAX_SAFE_INTEGER + 1, proof[1]],
  [Number.NaN, proof[1]],
  [proof[0], "C".repeat(64)],
  [proof[0], "c".repeat(63)],
  [proof[0], `${proof[1]}0`],
  [proof[0], another],
  [proof[0] + 1, proof[1]],
];

test("a missing or changed witness withholds every slice before or after the threshold", async () => {
  await run(
    Effect.gen(function* unstable() {
      for (const [index, invalid] of invalidEvidence.entries()) {
        for (const position of [0, 3]) {
          yield* TestClock.setTime(start - 1);
          const usage = yield* createToolUsage(
            Effect.void,
            `test-${index}-${position}`
          );
          yield* TestClock.setTime(start);
          for (const [i, person] of [...people, ...people].entries()) {
            if (i === position) {
              yield* usage.accept("unstable", [unknown], ...invalid);
            }
            yield* usage.accept(person, [jira], ...proof);
          }
          yield* TestClock.setTime(sealed);
          assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
        }
      }
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
    })
  );
});

test("service and uploaded observations require the same evidence, reset only in a new week", async () => {
  await run(
    Effect.gen(function* service() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* usage.completed(
        "other",
        "iii_call",
        "jira::issues::get",
        true,
        proof[0],
        another
      );
      yield* TestClock.setTime(start + weekMs);
      for (const caller of people) {
        yield* usage.completed(
          caller,
          "call",
          "jira::issues::get",
          false,
          0,
          another
        );
      }
      yield* TestClock.setTime(sealed + weekMs);
      const reports = (yield* usage.report()).weeks;
      assert.deepEqual(reports.at(-2), withheld);
      assert.equal(reports.at(-1)?.count, 3);
      assert.equal(reports.at(-1)?.failures, 0);
    })
  );
});

test("a replacement cannot certify its startup week or the preceding grace week", async () => {
  await run(
    Effect.gen(function* replaceCollector() {
      for (const [i, time] of [
        start,
        start + 1,
        start + weekMs - 1,
        start + weekMs,
        sealed - 1,
      ].entries()) {
        const pool = `pool-${i}`;
        yield* TestClock.setTime(start - 1);
        const original = yield* createToolUsage(Effect.void, pool);
        yield* TestClock.setTime(start);
        for (const caller of people) {
          yield* original.accept(caller, [jira], ...proof);
        }
        yield* TestClock.setTime(time);
        const replacement = yield* createToolUsage(Effect.void, pool);
        for (const caller of people) {
          yield* replacement.accept(caller, [jira], proof[0], another);
        }
        yield* TestClock.setTime(sealed);
        assert.equal(
          yield* replacement.accept("late", [jira], ...proof),
          false
        );
        assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
      }
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
    })
  );
});

test("a late mixed upload withholds only the affected week and does not leak fields", async () => {
  await run(
    Effect.gen(function* grace() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed - 1);
      const next = { ...jira, week: "2025-01-06" };
      for (const caller of people) {
        yield* usage.accept(caller, [jira, next], 0, another);
      }
      yield* TestClock.setTime(sealed);
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      yield* TestClock.setTime(sealed + weekMs);
      const report = yield* usage.report();
      assert.equal(report.weeks.at(-1)?.count, 6);
      assert.doesNotMatch(
        JSON.stringify(report),
        /directoryRevision|directoryHistory|d{64}|canary/u
      );
    })
  );
});

test("old releases remain untouched and withheld including a conflict at seal", async () => {
  await run(
    Effect.gen(function* olderFormat() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      const sql = yield* SqlClient.SqlClient;
      const legacy = JSON.stringify({ ...withheld, count: 17 });
      yield* sql`INSERT INTO pool_tool_weeks (pool,week,payload) VALUES ('pool',${week},${legacy})`;
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed);
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      yield* TestClock.setTime(sealed + 4 * weekMs);
      yield* usage.flush();
      assert.deepEqual(
        (yield* sql<{
          payload: string;
        }>`SELECT payload FROM pool_tool_weeks`).map((r) => r.payload),
        [legacy]
      );
    })
  );
});

test("a database rollback invalidates open samples and prior release proofs", async () => {
  await run(
    Effect.gen(function* rollback() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      const next = { ...jira, week: "2025-01-06" };
      for (const caller of people) {
        yield* usage.accept(caller, [next], ...proof);
      }
      yield* TestClock.setTime(sealed - 1);
      assert.equal(
        yield* Effect.isFailure(usage.accept("late", [jira], 0, another)),
        true
      );
      yield* TestClock.setTime(sealed);
      for (const caller of people) {
        yield* usage.accept(caller, [next], ...proof);
      }
      yield* TestClock.setTime(sealed + weekMs);
      const report = yield* usage.report();
      assert.deepEqual(report.weeks.at(-2), withheld);
      assert.deepEqual(report.weeks.at(-1), { ...withheld, week: next.week });
    })
  );
});

test("the database week governs startup, grace, service callbacks and closure despite application skew", async () => {
  await run(
    Effect.gen(function* skew() {
      let millis = start - 1;
      const database = Effect.sync(() => millis);
      yield* TestClock.setTime(start - 1);
      const original = yield* createCollector(database, Effect.void, "pool");
      const control = yield* createCollector(database, Effect.void, "control");
      millis = start;
      const replacement = yield* createCollector(
        database,
        Effect.void,
        "replacement"
      );
      for (const person of people) {
        yield* control.completed(
          person,
          "call",
          "jira::issues::get",
          false,
          ...proof
        );
      }
      yield* TestClock.setTime(start);
      for (const person of people) {
        yield* original.accept(person, [jira], ...proof);
        yield* replacement.accept(person, [jira], ...proof);
      }
      millis = sealed - 1;
      yield* TestClock.setTime(sealed);
      yield* original.flush();
      assert.equal(
        (yield* original.report()).weeks.some((row) => row.week === week),
        false
      );
      yield* TestClock.setTime(sealed - 1);
      assert.equal(
        yield* original.accept("different", [jira], 0, another),
        true
      );
      millis = sealed;
      assert.equal(yield* control.accept("late", [jira], 0, another), false);
      assert.deepEqual((yield* original.report()).weeks.at(-1), withheld);
      assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
      assert.equal((yield* control.report()).weeks.at(-1)?.count, 3);
    })
  );
});

test("replacement before Monday cannot reclaim a week even if the first writer missed the rollback", async () => {
  await run(
    Effect.gen(function* replace() {
      const sql = yield* SqlClient.SqlClient;
      for (const observed of [true, false]) {
        const pool = observed ? "observed" : "unobserved";
        yield* TestClock.setTime(start - 1);
        const original = yield* createToolUsage(Effect.void, pool);
        yield* TestClock.setTime(start);
        for (const person of people) {
          yield* original.accept(person, [jira], ...proof);
        }
        yield* original.accept("changed", [jira], 0, another);
        yield* TestClock.setTime(start - 1);
        if (observed) {
          assert.equal(yield* Effect.isFailure(original.flush()), true);
        }
        const replacement = yield* createToolUsage(Effect.void, pool);
        assert.deepEqual(
          yield* sql`SELECT * FROM pool_tool_calendar WHERE pool=${pool}`,
          [{ pool, week }]
        );
        yield* TestClock.setTime(start);
        for (const person of people) {
          yield* replacement.accept(person, [jira], 0, another);
        }
        yield* TestClock.setTime(sealed);
        assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
        const next = { ...jira, week: "2025-01-06" };
        for (const person of people) {
          yield* replacement.accept(person, [next], 0, another);
        }
        yield* TestClock.setTime(sealed + weekMs);
        assert.equal((yield* replacement.report()).weeks.at(-1)?.count, 6);
      }
    })
  );
});

test("calendar advance and ownership must commit before accepting observations", async () => {
  await run(
    Effect.gen(function* commit() {
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(start - 1);
      let checks = 0;
      let failAt = -1;
      const check = Effect.suspend(() => {
        checks += 1;
        return checks === failAt ? Effect.fail("lost") : Effect.void;
      });
      const usage = yield* createToolUsage(check, "pool");
      yield* TestClock.setTime(start);
      const submit = usage.accept("first", [jira], ...proof);
      assert.equal(yield* Effect.isFailure(sql.withTransaction(submit)), true);
      failAt = checks + 2;
      assert.equal(yield* Effect.flip(submit), "lost");
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_calendar`, [
        { pool: "pool", week: "2024-12-23" },
      ]);
      assert.equal(yield* submit, true);
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_calendar`, [
        { pool: "pool", week },
      ]);
      yield* TestClock.setTime(sealed);
      yield* usage.flush();
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_calendar`, [
        { pool: "pool", week: "2025-01-06" },
      ]);
    })
  );
});

test("a failed final check cannot hide a mixed upload or erase an observed close", async () => {
  await run(
    Effect.gen(function* failure() {
      for (const action of ["upload", "flush", "service"]) {
        let checks = 0;
        let failAt = -1;
        const check = Effect.suspend(() => {
          checks += 1;
          return checks === failAt ? Effect.fail("lost") : Effect.void;
        });
        yield* TestClock.setTime(start - 1);
        const usage = yield* createToolUsage(check, action);
        yield* TestClock.setTime(start);
        for (const caller of people) {
          yield* usage.accept(caller, [jira], ...proof);
        }
        failAt = checks + 2;
        if (action === "flush") {
          yield* TestClock.setTime(sealed);
          assert.equal(yield* Effect.flip(usage.flush()), "lost");
          yield* TestClock.setTime(sealed - 1);
          assert.equal(yield* Effect.isFailure(usage.flush()), true);
        } else if (action === "upload") {
          assert.equal(
            yield* Effect.flip(usage.accept("other", [jira], 0, another)),
            "lost"
          );
        } else {
          yield* usage.completed(
            "other",
            "call",
            "jira::issues::get",
            false,
            0,
            another
          );
        }
        yield* TestClock.setTime(sealed);
        assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT * FROM pool_tool_weeks WHERE pool=${action}`,
          []
        );
      }
    })
  );
});

test("an older Sunday clock reply cannot clear a Monday timeout waiting for the lock", async () => {
  await run(
    Effect.gen(function* delayedRead() {
      for (const alreadyUncertain of [false, true]) {
        yield* TestClock.setTime(start - 1);
        const sampled = yield* Deferred.make<undefined>();
        const resume = yield* Deferred.make<undefined>();
        let held = false;
        let available = true;
        const database = Effect.gen(function* read() {
          const now = yield* Clock.currentTimeMillis;
          if (held) {
            yield* Deferred.succeed(sampled, undefined);
            yield* Deferred.await(resume);
          }
          return now;
        });
        const usage = yield* createCollector(
          database,
          Effect.suspend(() => (available ? Effect.void : Effect.fail("lost"))),
          alreadyUncertain ? "again" : "once"
        );
        if (alreadyUncertain) {
          available = false;
          assert.equal(
            yield* Effect.isFailure(usage.accept("other", [jira], 0, another)),
            true
          );
          available = true;
        }
        held = true;
        const flushing = yield* Effect.forkChild(usage.flush());
        yield* Deferred.await(sampled);
        yield* TestClock.setTime(start + 1);
        const queued = yield* Effect.forkChild(
          usage.completed(
            "other",
            "call",
            "jira::issues::get",
            false,
            0,
            another
          )
        );
        yield* TestClock.adjust(251);
        yield* Fiber.join(queued);
        held = false;
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(flushing);
        for (const caller of people) {
          yield* usage.accept(caller, [jira], ...proof);
        }
        yield* TestClock.setTime(sealed);
        assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      }
    })
  );
});

test("a verified claim lost before intake withholds through the adjoining week", async () => {
  await run(
    Effect.gen(function* lostClaim() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      const reservation = usage.hold();
      reservation.invalidate();
      reservation.invalidate();
      reservation.release();
      yield* usage.flush();
      for (const caller of people) {
        yield* usage.accept(caller, [jira], 0, another);
      }
      yield* TestClock.setTime(sealed);
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      const next = { ...jira, week: "2025-01-06" };
      for (const caller of people) {
        yield* usage.accept(caller, [next], 0, another);
      }
      yield* TestClock.setTime(sealed + weekMs);
      assert.deepEqual((yield* usage.report()).weeks.at(-1), {
        ...withheld,
        week: next.week,
      });
      for (const caller of people) {
        yield* usage.accept(
          caller,
          [{ ...jira, week: "2025-01-13" }],
          0,
          another
        );
      }
      yield* TestClock.setTime(sealed + 2 * weekMs);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
    })
  );
});

test("replacement cannot requalify a failed first Monday intake after a Sunday rewind", async () => {
  await run(
    Effect.gen(function* firstIntake() {
      yield* TestClock.setTime(start - 1);
      let guard = 0;
      let failAt = -1;
      const original = yield* createToolUsage(
        Effect.suspend(() => {
          guard += 1;
          return guard === failAt ? Effect.fail("lost") : Effect.void;
        }),
        "pool"
      );
      yield* TestClock.setTime(start);
      failAt = guard + 2;
      assert.equal(
        yield* Effect.flip(original.accept("other", [jira], 0, another)),
        "lost"
      );
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_calendar`, [
        { pool: "pool", week: "2024-12-23" },
      ]);
      yield* TestClock.setTime(start - 1);
      const replacement = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start + 1);
      for (const caller of people) {
        yield* replacement.accept(caller, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed);
      assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
      for (const caller of people) {
        yield* replacement.accept(
          caller,
          [{ ...jira, week: "2025-01-06" }],
          ...proof
        );
      }
      yield* TestClock.setTime(sealed + weekMs);
      assert.equal((yield* replacement.report()).weeks.at(-1)?.count, 6);
    })
  );
});

test("a missed Monday observation cannot be cleared by a Sunday reading on the same writer", async () => {
  await run(
    Effect.gen(function* unsampled() {
      yield* TestClock.setTime(start - 1);
      let live = true;
      const usage = yield* createToolUsage(
        Effect.suspend(() => (live ? Effect.void : Effect.fail("lost"))),
        "pool"
      );
      yield* TestClock.setTime(start);
      live = false;
      assert.equal(
        yield* Effect.flip(usage.accept("other", [jira], 0, another)),
        "lost"
      );
      live = true;
      yield* TestClock.setTime(start - 1);
      yield* usage.flush();
      yield* TestClock.setTime(start + 1);
      for (const person of people) {
        yield* usage.accept(person, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed);
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      for (const person of people) {
        yield* usage.accept(
          person,
          [{ ...jira, week: "2025-01-06" }],
          ...proof
        );
      }
      yield* TestClock.setTime(sealed + weekMs);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
    })
  );
});

test("pending claims across Tuesday defer both SQL publication and report visibility", async () => {
  await run(
    Effect.gen(function* pendingClaims() {
      const sql = yield* SqlClient.SqlClient;
      for (const canceled of [true, false]) {
        const pool = canceled ? "canceled" : "resolved";
        yield* TestClock.setTime(start - 1);
        const usage = yield* createToolUsage(Effect.void, pool);
        yield* TestClock.setTime(sealed - 1);
        for (const caller of people) {
          yield* usage.accept(caller, [jira], ...proof);
        }
        const first = usage.hold();
        const second = usage.hold();
        yield* TestClock.setTime(sealed);
        yield* usage.flush();
        first.release();
        first.release();
        assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
        assert.deepEqual(
          yield* sql`SELECT * FROM pool_tool_weeks WHERE pool=${pool}`,
          []
        );
        if (canceled) {
          second.invalidate();
        }
        second.release();
        const row = (yield* usage.report()).weeks.at(-1);
        if (canceled) {
          assert.deepEqual(row, withheld);
          assert.deepEqual(
            yield* sql`SELECT * FROM pool_tool_weeks WHERE pool=${pool}`,
            []
          );
        } else {
          assert.equal(row?.count, 6);
        }
      }
    })
  );
});

test("reservations block selection even during a clock read but do not reopen a selected week", async () => {
  await run(
    Effect.gen(function* cutoff() {
      const sql = yield* SqlClient.SqlClient;
      for (const pool of ["reading", "selected"]) {
        const paused = yield* Deferred.make<undefined>();
        const resume = yield* Deferred.make<undefined>();
        const pause = Deferred.succeed(paused, undefined).pipe(
          Effect.andThen(Deferred.await(resume))
        );
        let closing = false;
        let checks = 0;
        const time = Clock.currentTimeMillis.pipe(
          Effect.tap(() =>
            closing && pool === "reading" ? pause : Effect.void
          )
        );
        const check = Effect.suspend(() => {
          if (closing && pool === "selected") {
            checks += 1;
            if (checks === 2) {
              return pause;
            }
          }
          return Effect.void;
        });
        yield* TestClock.setTime(start - 1);
        const usage = yield* createCollector(time, check, pool);
        yield* TestClock.setTime(sealed - 1);
        for (const caller of people) {
          yield* usage.accept(caller, [jira], ...proof);
        }
        yield* TestClock.setTime(sealed);
        closing = true;
        const task = yield* Effect.forkChild(usage.report());
        yield* Deferred.await(paused);
        const reservation = usage.hold();
        yield* Deferred.succeed(resume, undefined);
        const result = yield* Fiber.join(task);
        const before = pool === "reading";
        assert.equal(result.weeks.at(-1)?.count, before ? null : 6);
        const stored =
          yield* sql`SELECT * FROM pool_tool_weeks WHERE pool=${pool}`;
        assert.equal(stored.length, before ? 0 : 1);
        // A definitive Access refusal releases only the temporary reservation.
        reservation.release();
        assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      }
    })
  );
});

test("a lost prepared claim cannot requalify after a long rewind or replacement", async () => {
  await run(
    Effect.gen(function* rewind() {
      const sql = yield* SqlClient.SqlClient;
      for (const advance of [0, 1]) {
        for (const restart of [false, true]) {
          const pool = [restart, advance].join("-");
          const past = start - 30 * weekMs - 1;
          yield* TestClock.setTime(past);
          let usage = yield* createToolUsage(Effect.void, pool);
          yield* TestClock.setTime(start - advance);
          yield* usage.prepare();
          const reservation = usage.hold();
          yield* TestClock.setTime(start + 1);
          reservation.invalidate();
          reservation.release();
          assert.deepEqual(
            yield* sql`SELECT week FROM pool_tool_calendar WHERE pool=${pool}`,
            [{ week: advance === 0 ? "2025-01-06" : week }]
          );
          yield* TestClock.setTime(past);
          if (restart) {
            usage = yield* createToolUsage(Effect.void, pool);
          } else {
            assert.equal(yield* Effect.isFailure(usage.flush()), true);
          }
          yield* TestClock.setTime(start);
          for (const person of people) {
            yield* usage.accept(person, [jira], 0, another);
          }
          yield* TestClock.setTime(sealed);
          assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
          assert.deepEqual(
            yield* sql`SELECT * FROM pool_tool_weeks WHERE pool=${pool}`,
            []
          );
        }
      }
    })
  );
});

test("continuous later reservations do not block an older closed week", async () => {
  await run(
    Effect.gen(function* overlap() {
      yield* TestClock.setTime(start - 1);
      const usage = yield* createToolUsage(Effect.void, "pool");
      yield* TestClock.setTime(start);
      for (const person of people) {
        yield* usage.accept(person, [jira], ...proof);
      }
      const first = usage.hold();
      const second = usage.hold();
      yield* TestClock.setTime(sealed);
      yield* usage.flush();
      const later = usage.hold();
      second.release();
      assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
      first.release();
      first.release();
      yield* usage.flush();
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      const next = { ...jira, week: "2025-01-06" };
      for (const person of people) {
        yield* usage.accept(person, [next], ...proof);
      }
      yield* TestClock.setTime(sealed + weekMs);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, null);
      const last = usage.hold();
      later.release();
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      last.release();
    })
  );
});

test("post-grace intake never defers or erases an earlier week before the first flush", async () => {
  await run(
    Effect.gen(function* laterAdmission() {
      const sql = yield* SqlClient.SqlClient;
      for (const delay of [0, 10_000]) {
        const pool = String(delay);
        yield* TestClock.setTime(start - 1);
        const usage = yield* createToolUsage(Effect.void, pool);
        yield* TestClock.setTime(sealed - 1);
        for (const caller of people) {
          yield* usage.accept(caller, [jira], ...proof);
        }
        yield* TestClock.setTime(sealed + delay);
        yield* usage.prepare();
        const late = usage.hold();
        if (delay === 0) {
          assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
        }
        late.invalidate();
        late.release();
        assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
        const stored =
          yield* sql`SELECT week FROM pool_tool_weeks WHERE pool=${pool}`;
        assert.deepEqual(stored, [{ week }]);
        const next = { ...jira, week: "2025-01-06" };
        for (const caller of people) {
          yield* usage.accept(caller, [next], ...proof);
        }
        yield* TestClock.setTime(sealed + weekMs);
        const report = yield* usage.report();
        assert.equal(report.weeks.at(-2)?.count, 6);
        assert.equal(report.weeks.at(-1)?.count, null);
      }
    })
  );
});

test("only a loss on the earlier side of the grace boundary can erase that week", async () => {
  await run(
    Effect.gen(function* mixedClaims() {
      for (const lost of ["earlier", "later", "neither"]) {
        yield* TestClock.setTime(start - 1);
        const usage = yield* createToolUsage(Effect.void, lost);
        yield* TestClock.setTime(sealed - 1);
        for (const person of people) {
          yield* usage.accept(person, [jira], ...proof);
        }
        yield* usage.prepare();
        const earlier = usage.hold();
        yield* TestClock.setTime(sealed);
        yield* usage.prepare();
        const later = usage.hold();
        if (lost === "later") {
          later.invalidate();
        }
        assert.deepEqual((yield* usage.report()).weeks.at(-1), withheld);
        if (lost === "earlier") {
          earlier.invalidate();
        }
        earlier.release();
        earlier.invalidate();
        assert.equal(
          (yield* usage.report()).weeks.at(-1)?.count,
          lost === "earlier" ? null : 6
        );
        later.release();
      }
    })
  );
});

test("losing a new claim during the final check preserves the older release", async () => {
  await run(
    Effect.gen(function* commit() {
      yield* TestClock.setTime(start - 1);
      const paused = yield* Deferred.make<undefined>();
      const resume = yield* Deferred.make<undefined>();
      let checks = 0;
      let stop = -1;
      const usage = yield* createToolUsage(
        Effect.suspend(() => {
          checks += 1;
          return checks === stop
            ? Deferred.succeed(paused, undefined).pipe(
                Effect.andThen(Deferred.await(resume))
              )
            : Effect.void;
        }),
        "pool"
      );
      yield* TestClock.setTime(start);
      for (const caller of people) {
        yield* usage.accept(caller, [jira], ...proof);
      }
      yield* TestClock.setTime(sealed);
      yield* usage.prepare();
      stop = checks + 2;
      const task = yield* Effect.forkChild(usage.report());
      yield* Deferred.await(paused);
      const later = usage.hold();
      later.invalidate();
      later.release();
      yield* Deferred.succeed(resume, undefined);
      assert.equal((yield* Fiber.join(task)).weeks.at(-1)?.count, 6);
      assert.equal((yield* usage.report()).weeks.at(-1)?.count, 6);
      const replacement = yield* createToolUsage(Effect.void, "pool");
      assert.deepEqual((yield* replacement.report()).weeks.at(-1), withheld);
    })
  );
});

test.each([
  { failures: 0, partial: true },
  { failures: 1, partial: true },
  { failures: 0, partial: false },
  { failures: 1, partial: false },
])(
  "a withheld outcome never changes other actions (case %#)",
  async ({ failures, partial }) => {
    await Promise.all(
      [unknown, { ...unknown, connector: "jira", action: "search_issues" }].map(
        async (other) => {
          await run(
            Effect.gen(function* independent() {
              yield* TestClock.setTime(start - 1);
              const usage = yield* createToolUsage(Effect.void, "pool");
              yield* TestClock.setTime(start);
              const first = partial
                ? other
                : { ...other, failures: 1 - failures };
              for (const [index, caller] of people.entries()) {
                const row = index === 2 ? { ...other, failures } : first;
                assert.equal(
                  yield* usage.accept(caller, [jira, row], ...proof),
                  true
                );
              }
              yield* TestClock.setTime(sealed);
              const result = (yield* usage.report()).weeks.at(-1);
              const actions = [
                {
                  connector: "jira",
                  action: "get_issue",
                  count: 6,
                  failures: 3,
                },
              ];
              const named = other.connector === "jira";
              assert.deepEqual(result, {
                week,
                count: 9,
                failures: null,
                recognized: named ? 9 : 6,
                actions: named
                  ? [
                      ...actions,
                      {
                        connector: "jira",
                        action: "search_issues",
                        count: 3,
                        failures: null,
                      },
                    ]
                  : actions,
              });
            })
          );
        }
      )
    );
  }
);
