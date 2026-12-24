import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { liveLimits } from "health-contract/live-limits-source";
import { call, CallFailed, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  teamLiveLimits,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { notConfigured } from "../src/team-pool.ts";
import { teamLimitsLive } from "../src/team/panel-live-limits.ts";
import { configured, undecoded } from "./team-world.ts";

const read = async (
  answer: { readonly rows: readonly unknown[] } | CallFailed,
  pool = configured
) => {
  const events: WideEvent[] = [];
  const asked: unknown[] = [];
  const layer = serve(teamLimitsLive).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "browser:panel" },
        name: "gateway",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== liveLimits.id) {
            return proceed;
          }
          asked.push(payload);
          return answer instanceof CallFailed
            ? Effect.fail(answer)
            : Effect.succeed(answer);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(undecoded(teamLiveLimits), {}).pipe(
      Effect.result,
      Effect.provide(layer)
    )
  );
  assert.deepEqual(asked, pool === configured ? [{}] : []);
  assert.doesNotMatch(
    eventText(events),
    /planted|percent|nextReset|reservePercent/u
  );
  return result;
};

const row = {
  provider: "claude",
  name: "Weekly",
  measured: 2,
  without: 0,
  total: 3,
  cadence: "quarter",
  upper: 60,
};
const report = {
  asOf: 900_000,
  expiresAt: 1_800_000,
  reservePercent: 20,
  rows: [row],
};

test("the administrator read keeps unconfigured pools and provider failures private", async () => {
  assert.equal(teamLiveLimits.observable, false);
  const answer = await read(report);
  assert.ok(answer._tag === "Success");
  assert.deepEqual(answer.success, report);
  const fable = { ...report, rows: [{ ...row, name: "Fable" }] };
  const shown = await read(fable);
  assert.ok(shown._tag === "Success");
  assert.deepEqual(shown.success, fable);
  const absent = await read(report, notConfigured);
  assert.ok(
    absent._tag === "Failure" && absent.failure instanceof TeamNotConfigured
  );
  const failure = await read(
    new CallFailed({
      functionId: liveLimits.id,
      code: "planted",
      message: "planted",
    })
  );
  assert.ok(failure._tag === "Failure");
  assert.doesNotMatch(JSON.stringify(failure.failure), /planted/u);
});

const { without: _without, ...uncounted } = row;

test("the relay rejects individual, overprecise and conflicting balances", async () => {
  const invalid = [
    { account: "planted" },
    { asOf: 900_001 },
    { expiresAt: 1_800_001 },
    { rows: [row, row] },
    { rows: [uncounted] },
    ...[
      { percent: 68.12 },
      { upper: 0 },
      { upper: 67 },
      { observedAt: 900_000 },
      { validUntil: 960_000 },
      { nextReset: 3_600_000 },
      { resetTogether: false },
      { remaining: 1 },
      { resetAt: 123 },
      { measured: 4 },
      { without: -1 },
      { bucket: "planted" },
      { nextReset: 3_600_001 },
      { provider: "planted" },
      { name: "Unknown" },
      { name: "Fable", provider: "codex" },
      { name: "Sonnet", provider: "codex" },
    ].map((field) => ({ rows: [{ ...row, ...field }] })),
  ];
  const results = await Promise.all(
    invalid.map(async (extra) => await read({ ...report, ...extra }))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof UnexpectedTeamAnswer
    );
  }
});
