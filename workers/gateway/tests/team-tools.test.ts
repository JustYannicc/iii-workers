import assert from "node:assert/strict";

import {
  closedWeeks,
  compareActions,
  graceMs,
  reportClients,
  summarizeWeek,
  unavailableWeek,
  weekMs,
} from "@iii-workers/pools-tools/report";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { toolActionPairs } from "health-contract/tools";
import { call, CallFailed, eventText, serve, testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { toolsReport } from "ledger/contracts";
import { test } from "vitest";

import { catalog } from "../../../packages/pools-tools/src/catalog.ts";
import { createCollector } from "../../../packages/pools-tools/src/collector.ts";
import {
  teamTools,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { teamToolsLive, toolsSource } from "../src/team/panel-tools.ts";
import { notConfigured } from "../src/team/pending-sources.ts";
import { configured, undecoded } from "./team-world.ts";

const marker = "planted-tool-reply";
const start = Date.parse("2026-03-23T00:00:00Z");
const closed = start + weekMs + graceMs;
const week = "2026-03-23";
const action = {
  connector: "jira",
  action: "get_issue",
  count: 872_956_041,
  failures: 3,
};
const released = {
  week,
  count: action.count,
  failures: 3,
  recognized: action.count,
  actions: [action],
};
const report = <Row extends { week: string }>(last: Row) => ({
  clients: reportClients,
  weeks: [...closedWeeks(closed).slice(0, 3).map(unavailableWeek), last],
});

const read = async (
  answer: { readonly weeks: readonly unknown[] } | CallFailed,
  pool = configured
) => {
  const events: WideEvent[] = [];
  const asked: unknown[] = [];
  const layer = serve(teamToolsLive).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        name: "gateway",
        caller: { worker: "browser:tab" },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== toolsReport.id) {
            return proceed;
          }
          asked.push(payload);
          return answer instanceof CallFailed
            ? Effect.fail(answer)
            : Effect.succeed(answer);
        },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(undecoded(teamTools), {}).pipe(Effect.result, Effect.provide(layer))
  );
  assert.equal(events.length, 1);
  assert.deepEqual(asked, pool === configured ? [{}] : []);
  for (const text of [
    eventText(events),
    result._tag === "Failure" ? JSON.stringify(result.failure) : "",
  ]) {
    assert.ok(!text.includes(marker));
    assert.ok(!text.includes(String(action.count)));
    assert.ok(!text.includes(action.action));
  }
  return result;
};

test("the weekly report is an internal app read", () => {
  assert.equal(teamTools.callers, "app");
  const { internal } = teamTools;
  assert.equal(internal, true);
  assert.equal(teamTools.readOnly, true);
  assert.equal(toolsSource.id, toolsReport.id);
});

test("the dashboard matches the collector’s complete catalogue in release order", () => {
  const expected = catalog
    .toSorted(compareActions)
    .map(({ connector, action: name }) => `${connector}/${name}`);
  assert.deepEqual(
    toolActionPairs,
    expected,
    "Update toolActionPairs in packages/health-contract/src/tools.ts to match the collector catalogue in release order."
  );
});

const actions = catalog
  .map(({ connector, action: name }) => ({
    connector,
    action: name,
    count: 6,
    failures: 3,
  }))
  .toSorted(compareActions);
const all = summarizeWeek(week, actions);
assert.ok(all);
test.each([released, all, unavailableWeek(week)])(
  "only released rows reach the app in Ledger order, case %#",
  async (row) => {
    const expected = report(row);
    const result = await read(expected);
    assert.ok(result._tag === "Success");
    assert.equal(JSON.stringify(result.success), JSON.stringify(expected));
  }
);

test("an unconfigured gateway skips Ledger, and source failures carry no source text", async () => {
  const absent = await read(report(released), notConfigured);
  assert.ok(
    absent._tag === "Failure" && absent.failure instanceof TeamNotConfigured
  );
  const failed = await read(
    new CallFailed({
      functionId: toolsReport.id,
      message: marker,
      code: marker,
    })
  );
  assert.ok(failed._tag === "Failure" && failed.failure instanceof CallFailed);
  assert.equal(failed.failure.code, "ToolsUnavailable");
});

const valid = report(released);
const invalid = [
  { ...valid, clients: [marker] },
  { ...valid, weeks: valid.weeks.slice(1) },
  { ...valid, caller: marker },
  report({ ...released, week: "2026-03-24" }),
  report({ ...released, week: "2026-03-09" }),
  report({ ...released, count: action.count + 1 }),
  report({ ...released, recognized: action.count - 1 }),
  report({ ...released, failures: 4 }),
  report({ ...unavailableWeek(week), count: 0 }),
  report({ ...released, actions: [{ ...action, caller: marker }] }),
  report({ ...released, actions: [{ ...action, action: marker }] }),
  report({ ...released, actions: [{ ...action, connector: "unknown" }] }),
  ...[
    [2, null],
    [6, 1],
    [6, 5],
    [6, 0],
  ].map(([count, failures]) =>
    report({
      ...released,
      count,
      recognized: count,
      failures,
      actions: [{ ...action, count, failures }],
    })
  ),
];
test.each(invalid)(
  "refuse the entire malformed or inconsistent report, case %#",
  async (answer) => {
    const result = await read(answer);
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof UnexpectedTeamAnswer
    );
  }
);

test("one person's upload cannot change the panel before the release boundary", async () => {
  const db = databaseInMemory();
  let now = start - 1;
  const sample = Effect.gen(function* sampleWeeks() {
    const collector = yield* createCollector(
      Effect.sync(() => now),
      Effect.void,
      "pool"
    );
    now = closed - 1;
    const accept = (caller: string) =>
      collector.accept(
        caller,
        [{ week, connector: "jira", action: "get_issue", count: 2 }],
        1,
        "a".repeat(64)
      );
    assert.ok(yield* accept("a"));
    assert.ok(yield* accept("b"));
    const before = yield* collector.report();
    assert.ok(yield* accept("c"));
    const after = yield* collector.report();
    now = closed;
    yield* collector.flush();
    return { before, after, published: yield* collector.report() };
  });
  const { before, after, published } = await Effect.runPromise(
    sample.pipe(
      Effect.provide(
        Layer.merge(Sql.layer(), db.layer).pipe(Layer.provide(testLayer()))
      )
    )
  );
  const first = await read(before);
  assert.ok(first._tag === "Success");
  assert.deepEqual(await read(after), first);
  const last = await read(published);
  assert.ok(last._tag === "Success");
  assert.equal(published.weeks.at(-1)?.count, 6);
  assert.deepEqual(last.success, published);
});
