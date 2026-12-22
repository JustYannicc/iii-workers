import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { forecast } from "health-contract/forecast";
import {
  ForecastAdditionLimit,
  quotaReasons,
} from "health-contract/forecast-view";
import { call, CallFailed, eventText, serve, testLayer } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import { forecastLive } from "../../watch/src/capacity-forecast.ts";
import type { ReadForecast } from "../../watch/src/capacity-forecast.ts";
import { WatchUnavailable } from "../../watch/src/failure.ts";
import { forecastTier } from "../../watch/src/forecast-size.ts";
import { readSlot } from "../../watch/src/read-slot.ts";
import type { Projection } from "../../watch/src/report.ts";
import { teamForecastLive } from "../src/team/panel-forecast.ts";
import {
  ForecastRetry,
  TeamNotConfigured,
  teamForecast,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import { notConfigured } from "../src/team/pending-sources.ts";
import type { TeamPool } from "../src/team/pending-sources.ts";
import { configured, undecoded } from "./team-world.ts";

const MARKER = "planted-forecast-marker-5e2";

const plan = (provider: string, required: number | null) => ({
  provider,
  paid: 3,
  healthy: 3,
  quality: required === null ? ("learning" as const) : ("ready" as const),
  reason:
    required === null
      ? ("Fewer than two complete comparable periods are available" as const)
      : null,
  required,
  additional: required === null ? null : Math.max(0, required - 3),
  monthlyUsd: required === null ? null : required * 25,
  baseline: 1234.5,
  demand: 987.25,
  weeklyGap: -12,
  peakGap: 3.5,
  bindingAt: 1_797_000_060_000,
});

// The planner's answer, with the usage-derived figures set: Watch's own handler must null them
// before the gateway sees anything.
const projection = (teamSizes: readonly number[]): Projection => ({
  asOf: 1_797_000_000_000,
  enrolled: 5,
  stages: [0, ...teamSizes].map((added, at) => ({
    headcount: 5 + [0, ...teamSizes].slice(0, at + 1).reduce((a, b) => a + b),
    monthEndUsd: 150 + added * 10,
    incrementalMonthlyUsd: added * 10,
    annualUsd: (150 + added * 10) * 12,
    providers: [plan("codex", 3 + at), plan("claude", null)],
  })),
});

type Answer = Effect.Effect<unknown, CallFailed>;

// The real Watch handler behind the real pass-through, in one test engine. Watch checks the
// caller is the gateway, which it is: the gateway's own invocation calls it.
const world = (
  pool: Layer.Layer<TeamPool>,
  read: ReadForecast<never> = ({ teamSizes }) =>
    Effect.succeed(projection(teamSizes)),
  override?: Answer,
  events: WideEvent[] = [],
  windows?: number,
  slot = readSlot()
) => {
  const asked: string[] = [];
  const size =
    windows === undefined ? undefined : Effect.succeed(forecastTier(windows));
  const layer = serve(
    teamForecastLive,
    forecastLive(read, undefined, slot, size)
  ).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "browser:console-1" },
        name: "gateway",
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== forecast.id) {
            return proceed;
          }
          asked.push(JSON.stringify(payload));
          return override ?? proceed;
        },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return { asked, layer };
};

test("the app receives the current maximum on a read and on a rejected addition", async () => {
  const { layer } = world(configured, undefined, undefined, [], 94);
  const ask = (n: number) =>
    call(teamForecast, { teamSizes: [n] }).pipe(Effect.provide(layer));
  const answer = await Effect.runPromise(ask(8));
  assert.equal(answer.maxAdded, 8);
  const failure = await Effect.runPromise(Effect.flip(ask(9)));
  assert.ok(failure instanceof ForecastAdditionLimit);
  assert.equal(failure.maxAdded, 8);
});

test("only the gateway page reads the forecast", () => {
  assert.equal(teamForecast.id, "gateway::team::forecast");
  const { internal } = teamForecast;
  assert.equal(internal, true);
  assert.equal(teamForecast.readOnly, true);
  assert.equal(teamForecast.callers, "app");
});

test("the wire input is exactly the source's: ascending, distinct additions and nothing else", () => {
  const decode = Schema.decodeUnknownOption(teamForecast.json.input);
  for (const valid of [
    { teamSizes: [] },
    { teamSizes: [8] },
    { teamSizes: [1, 1000] },
  ]) {
    assert.equal(decode(valid)._tag, "Some", JSON.stringify(valid));
  }
  for (const invalid of [
    {},
    { teamSizes: [8], extra: 1 },
    { teamSizes: [12, 8] },
    { teamSizes: [8, 8] },
    { teamSizes: [0] },
    { teamSizes: [1001] },
    { teamSizes: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    [],
    null,
  ]) {
    assert.equal(decode(invalid)._tag, "None", JSON.stringify(invalid));
  }
});

// Watch answers only the gateway, so the direct read runs in an engine of its own where the
// caller is the gateway, on the same planner answer.
const direct = (teamSizes: readonly number[]) =>
  call(undecoded(forecast), { teamSizes }).pipe(
    Effect.provide(
      serve(
        forecastLive(({ teamSizes: asked }) =>
          Effect.succeed(projection(asked))
        )
      ).pipe(
        Layer.provideMerge(
          testLayer({ caller: { worker: "gateway" }, name: "watch" })
        )
      )
    )
  );

for (const teamSizes of [[], [8], [8, 12]]) {
  test(`the gateway passes Watch's bytes unchanged for ${JSON.stringify(teamSizes)}`, async () => {
    const { layer, asked } = world(configured);
    const source = await Effect.runPromise(direct(teamSizes));
    const through = await Effect.runPromise(
      call(undecoded(teamForecast), { teamSizes }).pipe(Effect.provide(layer))
    );
    assert.equal(JSON.stringify(through), JSON.stringify(source));
    // The page's own input, and nothing of the gateway's, reached Watch.
    assert.deepEqual(asked, [JSON.stringify({ teamSizes })]);
    assert.doesNotMatch(JSON.stringify(through), /1234|987|1797000060000/u);
  });
}

test("the forecast forwards only fixed quota explanations", async () => {
  const input = projection([]);
  const providers = Object.values(quotaReasons).map((reason) => ({
    ...plan("claude", null),
    reason,
  }));
  const { layer } = world(configured, () =>
    Effect.succeed({
      ...input,
      stages: input.stages.map((stage) => ({ ...stage, providers })),
    })
  );
  const answer = await Effect.runPromise(
    call(teamForecast, { teamSizes: [] }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(
    answer.stages[0]?.providers.map((row) => row.reason),
    Object.values(quotaReasons)
  );
});

test("no team settings means no source call", async () => {
  const { layer, asked } = world(notConfigured);
  const failure = await Effect.runPromise(
    Effect.flip(call(teamForecast, { teamSizes: [] })).pipe(
      Effect.provide(layer)
    )
  );
  assert.ok(failure instanceof TeamNotConfigured);
  assert.deepEqual(asked, []);
});

test("Watch's failures stay failures of their kind, in fixed words, with nothing of the source's", async () => {
  const events: WideEvent[] = [];
  const reads: ReadForecast<never>[] = [
    () => Effect.fail(new WatchUnavailable({ message: MARKER })),
    () => Effect.die(new Error(MARKER)),
  ];
  const failures = await Effect.runPromise(
    Effect.all(
      reads.map((read) =>
        Effect.flip(call(teamForecast, { teamSizes: [8] })).pipe(
          Effect.provide(world(configured, read, undefined, events).layer)
        )
      )
    )
  );
  for (const failure of failures) {
    assert.ok(failure instanceof CallFailed);
    assert.equal(failure.code, "ForecastUnavailable");
    assert.ok(!JSON.stringify(failure).includes(MARKER));
  }
  assert.ok(!eventText(events).includes(MARKER));
});

test("a busy forecast reaches the page as a failure it can try again", async () => {
  const failure = await Effect.runPromise(
    Effect.flip(call(teamForecast, { teamSizes: [] })).pipe(
      Effect.provide(
        world(
          configured,
          undefined,
          Effect.fail(
            new CallFailed({
              code: "ForecastBusy",
              functionId: forecast.id,
              message: MARKER,
            })
          )
        ).layer
      )
    )
  );
  assert.ok(failure instanceof ForecastRetry);
  assert.equal(failure.reason, "busy");
  assert.ok(!JSON.stringify(failure).includes(MARKER));
});

const rejectedAddition = (n: number) =>
  Effect.flip(call(teamForecast, { teamSizes: [n] }));

for (const mode of ["legacy", "redacted"]) {
  test(`a ${mode} dashboard distinguishes busy from a smaller addition limit`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const slot = readSlot();
    const { layer } = world(configured, undefined, undefined, [], 94, slot);
    const [busy, limit] = await Effect.runPromise(
      slot
        .monitor(Effect.all([rejectedAddition(8), rejectedAddition(9)]))
        .pipe(Effect.provide(layer))
    );
    assert.ok(busy instanceof ForecastRetry);
    assert.equal(busy.reason, "busy");
    assert.ok(limit instanceof ForecastAdditionLimit);
    assert.equal(limit.maxAdded, 8);
  });
}

test("an answer outside the closed shape is refused, never reshaped", async () => {
  const good = projection([]);
  const answers: unknown[] = [
    { ...good, extra: MARKER },
    { ...good, enrollment: "empty" },
    { asOf: null, enrolled: 0, stages: [] },
    { asOf: null, enrolled: null, stages: [], learningSince: 123 },
    { asOf: null, enrolled: null, stages: [], enrollment: MARKER },
    { ...good, stages: [{ ...good.stages[0], replay: MARKER }] },
    {
      ...good,
      stages: [
        {
          ...good.stages[0],
          providers: [{ ...plan("codex", 3), reason: `Needs ${MARKER}` }],
        },
      ],
    },
  ];
  const failures = await Effect.runPromise(
    Effect.all(
      answers.map((answer) =>
        Effect.flip(call(teamForecast, { teamSizes: [] })).pipe(
          Effect.provide(
            world(configured, undefined, Effect.succeed(answer)).layer
          )
        )
      )
    )
  );
  for (const failure of failures) {
    assert.ok(failure instanceof UnexpectedTeamAnswer);
    assert.ok(!JSON.stringify(failure).includes(MARKER));
  }
});
