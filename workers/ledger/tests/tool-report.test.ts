import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Effect, Exit, Layer, Tracer } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { toolsReport, ToolsUnavailable } from "../src/contracts.ts";
import { toolsReportLive } from "../src/tool-report.ts";
import { reportClient } from "./report-client.ts";

const week = "2026-03-23";
const now = Date.parse("2026-03-31T00:00:00Z");
const marker = "private-tool-marker";
const action = {
  connector: "jira",
  action: "get_issue",
  count: 15,
  failures: null,
};
const release = {
  week,
  count: 15,
  failures: null,
  recognized: 15,
  actions: [action],
};

const invoke = async (
  rows: readonly { week: string; payload: string }[],
  worker = "gateway",
  failure?: "defect" | "failure" | "unconfigured"
) => {
  const events: WideEvent[] = [];
  const spans: Tracer.Span[] = [];
  const statements: string[] = [];
  const database = Layer.effect(SqlClient.SqlClient)(
    reportClient((sql) => {
      statements.push(sql);
      if (failure === "defect") {
        return Effect.die(new Error(marker));
      }
      return Effect.succeed(
        sql.includes("clock_timestamp") ? [{ millis: now }] : rows
      );
    })
  ).pipe(Layer.provide(Reactivity.layer));
  const source =
    failure === "failure"
      ? Layer.effect(SqlClient.SqlClient)(Effect.fail(marker))
      : database;
  const live = serve(
    toolsReportLive(failure === "unconfigured" ? null : source)
  ).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const tracer = Tracer.make({
    span: (options) => {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);
      return span;
    },
  });
  const exit = await Effect.runPromiseExit(
    call(toolsReport, { days: 90, clock: marker }).pipe(
      Effect.provide(live),
      Effect.provideService(Tracer.Tracer, tracer)
    )
  );
  assert.ok(events.length > 0);
  assert.ok(spans.length > 0);
  assert.ok(!inspect([exit, events, spans], { depth: null }).includes(marker));
  return { exit, statements, events };
};

test("only the four closed weeks appear, with fixed nulls for absent or invalid releases", async () => {
  const empty = await invoke([]);
  assert.ok(Exit.isSuccess(empty.exit));
  assert.deepEqual(
    empty.exit.value.weeks,
    ["2026-03-02", "2026-03-09", "2026-03-16", week].map((monday) => ({
      week: monday,
      count: null,
      failures: null,
      recognized: null,
      actions: [],
    }))
  );
  assert.equal(empty.statements.length, 2);
  assert.match(
    empty.statements[1] ?? "",
    /FROM ledger_tool_weeks WHERE week IN/u
  );
  const valid = await invoke([{ week, payload: JSON.stringify(release) }]);
  assert.ok(Exit.isSuccess(valid.exit));
  assert.deepEqual(valid.exit.value.weeks.at(-1), release);
  const hidden = await invoke([
    { week, payload: JSON.stringify({ ...release, week: "2026-03-16" }) },
    {
      week: "2026-03-16",
      payload: JSON.stringify({
        ...release,
        week: "2026-03-16",
        caller: marker,
      }),
    },
    {
      week: "2026-03-09",
      payload: JSON.stringify({
        ...release,
        week: "2026-03-09",
        actions: [{ ...action, action: marker }],
      }),
    },
    {
      week: "2026-03-02",
      payload: JSON.stringify({
        ...release,
        week: "2026-03-02",
        actions: [{ ...action, salt: marker }],
      }),
    },
  ]);
  assert.ok(Exit.isSuccess(hidden.exit));
  assert.deepEqual(hidden.exit.value, empty.exit.value);
});

test("the caller check precedes SQL and every failure has the same fixed text", async () => {
  const denied = await invoke([], "another");
  assert.deepEqual(denied.statements, []);
  for (const { exit } of [
    denied,
    await invoke([], "gateway", "unconfigured"),
    await invoke([], "gateway", "defect"),
    await invoke([], "gateway", "failure"),
  ]) {
    assert.ok(Exit.isFailure(exit));
    const [reason] = exit.cause.reasons;
    assert.ok(
      reason?._tag === "Fail" && reason.error instanceof ToolsUnavailable
    );
    assert.equal(reason.error.message, "Weekly tool report unavailable");
  }
});
