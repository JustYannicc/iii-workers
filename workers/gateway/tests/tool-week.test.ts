import assert from "node:assert/strict";

import type { Principal } from "access/client";
import { Effect, Layer, ManagedRuntime } from "effect";
import type { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { onTestFinished, test } from "vitest";

import {
  openToolUsage,
  productionToolIntake,
} from "../src/team/tool-intake.ts";

const week = "2024-12-30";
const start = Date.parse(week);
const end = Date.parse("2025-01-07");
const rows = [
  { week, connector: "jira", action: "get_issue", count: 2, failures: 1 },
];
const callers = ["canary-a", "canary-b", "canary-c"];

test.each([
  "stable",
  "legacy",
  "changed",
  "lost",
  "mixed",
  "service",
  "next-week service",
  "returning",
])("only a stable reserved week releases (%s)", async (scenario) => {
  const db = databaseInMemory();
  const layer = Layer.merge(Sql.layer(), db.layer).pipe(
    Layer.provideMerge(testLayer())
  );
  let now = start - 1000;
  // Fix the database clock on each SQLite transaction in this test only.
  const seconds = () => now / 1000;
  const check = Effect.sync(() => {
    for (const { conn } of db.open.values()) {
      conn.function("unixepoch", { varargs: true }, seconds);
    }
  });
  const runtime = ManagedRuntime.make(layer);
  onTestFinished(async () => {
    await runtime.dispose();
  });
  const run = async <A, E>(
    task: Effect.Effect<A, E, SqlClient.SqlClient>,
    signal?: AbortSignal
  ) => await runtime.runPromise(task, signal ? { signal } : undefined);
  assert.equal(
    await run(openToolUsage({ tools: false, pool: "pool" }, check)),
    null
  );
  assert.equal(db.calls.length, 0);
  const tools = await run(openToolUsage({ tools: true, pool: "pool" }, check));
  assert.ok(tools);
  const ids = scenario === "returning" ? ["old", "middle", "new"] : callers;
  let attempts = 0;
  const intake = productionToolIntake(
    {
      consumeTools: async (): Promise<Principal> => {
        const i = attempts;
        attempts += 1;
        await Promise.resolve();
        if (scenario === "lost" && i === 3) {
          throw new Error("No reply");
        }
        const changed = scenario === "changed" && i === 3;
        const principal: Principal = {
          caller: ids[i % 3] ?? "other",
          team: "",
          admin: false,
          entitlements: [],
          expiresAt: end,
          credential: "unused",
          maxConcurrent: 1,
        };
        if (scenario === "legacy") {
          return principal;
        }
        return {
          ...principal,
          directoryRevision: scenario === "returning" ? i : 1,
          directoryHistory: (changed ? "b" : "a").repeat(64),
        };
      },
    },
    tools,
    run
  );
  const send = async () =>
    await intake("fixture", rows, new AbortController().signal);
  now = start;
  assert.deepEqual(await Promise.all(callers.map(send)), [true, true, true]);
  const monday = Date.parse("2025-01-06");
  now = scenario === "service" ? monday - 1000 : monday;
  if (scenario === "lost") {
    await assert.rejects(send(), /No reply/u);
  }
  if (scenario === "changed") {
    assert.equal(await send(), true);
  }
  if (scenario === "mixed") {
    assert.equal(await run(tools.accept("other", rows)), true);
  }
  if (scenario === "service" || scenario === "next-week service") {
    await run(tools.completed("other", "call", "jira::issues::get", false));
  }
  assert.equal(attempts, scenario === "lost" || scenario === "changed" ? 4 : 3);
  now = end;
  await run(tools.flush());
  const report = await run(tools.report());
  const result = report.weeks.at(-1);
  const stored = db.main.prepare("SELECT payload FROM pool_tool_weeks").all();
  if (scenario === "stable" || scenario === "next-week service") {
    assert.deepEqual(result, {
      week,
      count: 6,
      recognized: 6,
      failures: 3,
      actions: [
        { connector: "jira", action: "get_issue", count: 6, failures: 3 },
      ],
    });
    assert.equal(stored.length, 1);
  } else {
    assert.deepEqual(result, {
      week,
      count: null,
      recognized: null,
      failures: null,
      actions: [],
    });
    assert.deepEqual(stored, []);
  }
  assert.doesNotMatch(
    JSON.stringify(db.calls),
    /canary-|directoryRevision|directoryHistory|a{64}|b{64}/u
  );
});
