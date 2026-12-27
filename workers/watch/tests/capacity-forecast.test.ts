import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { ForecastReason } from "health-contract/forecast-view";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  EXACT_FIGURES,
  forecastLive,
  offlineForecast,
  published,
} from "../src/capacity-forecast.ts";
import type { ReadForecast } from "../src/capacity-forecast.ts";
import { forecast } from "../src/contracts.ts";
import { WatchUnavailable } from "../src/failure.ts";
import type { Projection } from "../src/report.ts";

const MARKER = "planted-forecast-marker-7d1";

const plan = (
  provider: string,
  quality: "learning" | "ready" | "review",
  required: number | null
) => ({
  provider,
  paid: 3,
  healthy: 3,
  quality,
  reason:
    quality === "learning"
      ? ("Fewer than two complete comparable periods are available" as const)
      : null,
  required,
  additional: required === null ? null : Math.max(0, required - 3),
  monthlyUsd: required === null ? null : required * 25,
  baseline: quality === "ready" ? 1234.5 : null,
  demand: quality === "ready" ? 987.25 : null,
  weeklyGap: quality === "ready" ? -12 : null,
  peakGap: quality === "ready" ? 3.5 : null,
  bindingAt: quality === "ready" ? 1_797_000_060_000 : null,
});

// A planner answer with the fields a projection carries, and one it might
// grow (replay), which must never reach the page.
const synthetic: Projection = {
  asOf: 1_797_000_000_000,
  enrolled: 5,
  stages: [
    {
      headcount: 5,
      monthEndUsd: 150,
      incrementalMonthlyUsd: 0,
      annualUsd: 1800,
      providers: [
        Object.assign(plan("alpha", "ready", 3), {
          replay: { marker: MARKER },
        }),
        plan("beta", "learning", null),
      ],
    },
    {
      headcount: 8,
      monthEndUsd: 200,
      incrementalMonthlyUsd: 50,
      annualUsd: 2400,
      providers: [plan("alpha", "ready", 5), plan("beta", "learning", null)],
    },
  ],
};

const serveWith = (
  read: ReadForecast<never> | undefined,
  caller: string,
  events: WideEvent[] = []
) =>
  serve(read === undefined ? offlineForecast : forecastLive(read)).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          worker: caller,
          function: "gateway::team::forecast",
          invocation: "test-call",
        },
        name: "watch",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );

const outcomes = (events: readonly WideEvent[]) =>
  events.flatMap((event) =>
    event.action === forecast.id ? [event.forecast] : []
  );

test("the gateway gets the planner's projection, field by field, with the usage-derived figures null", async () => {
  const asked: (readonly number[])[] = [];
  const events: WideEvent[] = [];
  const read: ReadForecast<never> = ({ teamSizes }) =>
    Effect.sync(() => {
      asked.push(teamSizes);
      return synthetic;
    });
  const answer = await Effect.runPromise(
    call(forecast, { teamSizes: [8] }).pipe(
      Effect.provide(serveWith(read, "gateway", events))
    )
  );
  assert.deepEqual(asked, [[8]]);
  assert.equal(EXACT_FIGURES, false);
  assert.deepEqual(answer, {
    asOf: synthetic.asOf,
    enrolled: 5,
    stages: synthetic.stages.map((stage) => ({
      headcount: stage.headcount,
      monthEndUsd: stage.monthEndUsd,
      incrementalMonthlyUsd: stage.incrementalMonthlyUsd,
      annualUsd: stage.annualUsd,
      providers: stage.providers.map((row) => ({
        provider: row.provider,
        paid: row.paid,
        healthy: row.healthy,
        quality: row.quality,
        reason: row.reason,
        required: row.required,
        additional: row.additional,
        monthlyUsd: row.monthlyUsd,
        baseline: null,
        demand: null,
        weeklyGap: null,
        peakGap: null,
        bindingAt: null,
      })),
    })),
  });
  assert.ok(!JSON.stringify(answer).includes(MARKER));
  assert.deepEqual(outcomes(events), ["ok"]);
  // The wide event carries the outcome and nothing of the sizes or answer.
  assert.doesNotMatch(eventText(events), /alpha|beta|1234|987|teamSizes|"8"/u);
});

test("a planner still learning reads as its own learning state, with its reason", async () => {
  const learning: Projection = {
    asOf: null,
    enrolled: 4,
    stages: [
      {
        headcount: 4,
        monthEndUsd: null,
        incrementalMonthlyUsd: null,
        annualUsd: null,
        providers: [plan("alpha", "learning", null)],
      },
    ],
  };
  const answer = await Effect.runPromise(
    call(forecast, { teamSizes: [] }).pipe(
      Effect.provide(serveWith(() => Effect.succeed(learning), "gateway"))
    )
  );
  assert.equal(answer.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(
    answer.stages[0]?.providers[0]?.reason,
    "Fewer than two complete comparable periods are available"
  );
  assert.equal(answer.stages[0]?.providers[0]?.required, null);
});

test("any caller but the gateway is refused before the read", async () => {
  let reads = 0;
  const read: ReadForecast<never> = () =>
    Effect.sync(() => {
      reads += 1;
      return synthetic;
    });
  const events: WideEvent[] = [];
  const callers = ["harness", "browser:console", "iii-cli:call", "pools", ""];
  const refusals = await Effect.runPromise(
    Effect.all(
      callers.map((caller) =>
        Effect.flip(
          call(forecast, { teamSizes: [] }).pipe(
            Effect.provide(serveWith(read, caller, events))
          )
        )
      )
    )
  );
  assert.deepEqual(
    refusals.map((failure) => [failure._tag, failure.message]),
    callers.map(() => [
      "ForecastRefused",
      "watch::forecast answers the gateway only",
    ])
  );
  assert.equal(reads, 0);
  assert.deepEqual(
    outcomes(events),
    callers.map(() => "refused")
  );
});

for (const [worker, tag, message] of [
  ["gateway", "ForecastUnavailable", "Capacity forecast unavailable"],
  ["other", "ForecastRefused", "watch::forecast answers the gateway only"],
] as const) {
  test(`unconfigured Watch answers ${worker} with ${tag}`, async () => {
    const failure = await Effect.runPromise(
      call(forecast, { teamSizes: [] }).pipe(
        Effect.flip,
        Effect.provide(serveWith(undefined, worker))
      )
    );
    assert.equal(failure._tag, tag);
    assert.equal(failure.message, message);
  });
}

test("sizes out of order, repeated, out of range or too many are refused before the read, never echoed", async () => {
  let reads = 0;
  const read: ReadForecast<never> = () =>
    Effect.sync(() => {
      reads += 1;
      return synthetic;
    });
  // Distinctive values, so an echo would show; none is a path index or bound.
  const rejected = [
    [977, 513],
    [613, 613],
    [-373],
    [1777],
    [101, 102, 103, 104, 105, 106, 107, 108, 109],
    [7.25],
  ];
  const failures = await Effect.runPromise(
    Effect.all(
      rejected.map((teamSizes) =>
        call(forecast, { teamSizes }).pipe(
          Effect.flip,
          Effect.provide(serveWith(read, "gateway"))
        )
      )
    )
  );
  assert.match(
    JSON.stringify(failures[0]),
    /Team sizes must be ascending and distinct/u
  );
  for (const [at, failure] of failures.entries()) {
    const text = JSON.stringify(failure);
    for (const size of rejected[at] ?? []) {
      assert.ok(!text.includes(String(size)), text);
    }
  }
  assert.equal(reads, 0);
});

test("a failed or unexpected read is the fixed unavailable failure, with nothing of the failure kept", async () => {
  const events: WideEvent[] = [];
  const reads: ReadForecast<never>[] = [
    () => Effect.fail(new WatchUnavailable({ message: MARKER })),
    () => Effect.die(new Error(MARKER)),
    () =>
      Effect.succeed({
        asOf: synthetic.asOf,
        enrolled: synthetic.enrolled,
        stages: [
          {
            headcount: 5,
            monthEndUsd: null,
            incrementalMonthlyUsd: null,
            annualUsd: null,
            providers: [
              {
                ...plan("alpha", "review", null),
                reason: `Needs ${MARKER} more accounts`,
              },
            ],
          },
        ],
      }),
  ];
  const failures = await Effect.runPromise(
    Effect.all(
      reads.map((read) =>
        call(forecast, { teamSizes: [] }).pipe(
          Effect.flip,
          Effect.provide(serveWith(read, "gateway", events))
        )
      )
    )
  );
  for (const failure of failures) {
    assert.equal(failure._tag, "ForecastUnavailable");
    assert.equal(failure.message, "Capacity forecast unavailable");
    assert.ok(!JSON.stringify(failure).includes(MARKER));
  }
  assert.deepEqual(outcomes(events), [
    "unavailable",
    "unavailable",
    "unavailable",
  ]);
  assert.ok(!eventText(events).includes(MARKER));
});

test("one read runs at a time: a second is refused while it runs, and the slot frees after it", async () => {
  await Effect.runPromise(
    Effect.gen(function* oneAtATime() {
      const entered = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      let reads = 0;
      const read: ReadForecast<never> = () =>
        Effect.gen(function* held() {
          reads += 1;
          if (reads === 1) {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          }
          return synthetic;
        });
      const live = serveWith(read, "gateway");
      const ask = call(forecast, { teamSizes: [] }).pipe(Effect.provide(live));
      // One layer, so both calls reach the same implementation.
      yield* Effect.gen(function* both() {
        const first = yield* Effect.forkChild(ask);
        yield* Deferred.await(entered);
        const second = yield* Effect.flip(ask);
        assert.equal(second._tag, "ForecastBusy");
        assert.equal(
          second.message,
          "A capacity forecast is already being read"
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        yield* ask;
      });
      assert.equal(reads, 2);
    })
  );
});

test("an interrupted read frees the slot", async () => {
  await Effect.runPromise(
    Effect.gen(function* interrupted() {
      const entered = yield* Deferred.make<undefined>();
      let reads = 0;
      const read: ReadForecast<never> = () =>
        Effect.gen(function* stuck() {
          reads += 1;
          if (reads === 1) {
            yield* Deferred.succeed(entered, undefined);
            return yield* Effect.never;
          }
          return synthetic;
        });
      const implementation = forecastLive(read);
      const live = serve(implementation).pipe(
        Layer.provideMerge(
          testLayer({ name: "watch", caller: { worker: "gateway" } })
        )
      );
      const ask = call(forecast, { teamSizes: [] }).pipe(Effect.provide(live));
      const first = yield* Effect.forkChild(ask);
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(first);
      yield* ask;
      assert.equal(reads, 2);
    })
  );
});

test("only a gateway that asks for it learns of an account kept apart", async () => {
  const [stage] = synthetic.stages;
  const [row] = stage?.providers ?? [];
  assert.ok(stage && row);
  const beside = {
    ...synthetic,
    stages: [{ ...stage, providers: [{ ...row, apart: 1 }] }],
  };
  const live = serveWith(() => Effect.succeed(beside), "gateway");
  const read = async (input: typeof forecast.input.Type) => {
    const answer = await Effect.runPromise(
      call(forecast, input).pipe(Effect.provide(live))
    );
    const [shown] = answer.stages[0]?.providers ?? [];
    return [shown?.apart, shown?.required];
  };
  assert.deepEqual(await read({ apart: true, teamSizes: [] }), [
    1,
    row.required,
  ]);
  assert.deepEqual(await read({ teamSizes: [] }), [undefined, null]);
});

test("a read past its deadline is the fixed unavailable failure, and frees the slot", async () => {
  let reads = 0;
  const read: ReadForecast<never> = () =>
    Effect.suspend(() => {
      reads += 1;
      return reads === 1 ? Effect.never : Effect.succeed(synthetic);
    });
  const live = serve(forecastLive(read, "20 millis")).pipe(
    Layer.provideMerge(
      testLayer({ name: "watch", caller: { worker: "gateway" } })
    )
  );
  const ask = call(forecast, { teamSizes: [] }).pipe(Effect.provide(live));
  const late = await Effect.runPromise(Effect.flip(ask));
  assert.equal(late._tag, "ForecastUnavailable");
  assert.equal(late.message, "Capacity forecast unavailable");
  await Effect.runPromise(ask);
  assert.equal(reads, 2);
});

test("every reason the planner can give is in the contract's closed list", () => {
  const source = readFileSync(
    new URL("../src/projection.ts", import.meta.url),
    "utf-8"
  );
  const reasons = [
    ...source.matchAll(/"(?<text>[A-Z][a-z][^"]{15,})"/gu),
  ].flatMap((match) =>
    match.groups?.text === undefined ? [] : [match.groups.text]
  );
  assert.ok(reasons.length >= 10);
  const isReason = Schema.is(ForecastReason);
  for (const reason of reasons) {
    assert.ok(isReason(reason), reason);
  }
});

test("published keeps only the contract's fields", async () => {
  const answer = await Effect.runPromise(published(synthetic));
  assert.deepEqual(
    Object.keys(answer.stages[0]?.providers[0] ?? {}).toSorted(),
    [
      "additional",
      "baseline",
      "bindingAt",
      "demand",
      "healthy",
      "monthlyUsd",
      "paid",
      "peakGap",
      "provider",
      "quality",
      "reason",
      "required",
      "weeklyGap",
    ]
  );
});

test("agents are denied the forecast", () => {
  const rules = readFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  assert.match(rules, /^\s*- "!watch::forecast"$/mu);
});
