import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  dashboardInputChecks,
  EmptyDashboardInput,
} from "health-contract/dashboard-input";
import { quotaReasons } from "health-contract/forecast-view";
import { gauges } from "health-contract/gauge-source";
import type { Gauges } from "health-contract/gauges";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { onTestFinished, test, vi } from "vitest";

import { gaugesLive } from "../../watch/src/gauges.ts";
import { readSlot } from "../../watch/src/read-slot.ts";
import { notConfigured } from "../src/team-pool.ts";
import { teamGaugesLive } from "../src/team/panel-gauges.ts";
import {
  GaugeRetry,
  teamGauges,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import { configured, undecoded } from "./team-world.ts";

const now = Date.now();
const estimate = {
  provider: "codex",
  observedAt: now,
  expiresAt: now + 120_000,
  state: "ready",
  weeks: 4,
  sparePercent: 31,
  reservePercent: 15,
  distancePoints: 16,
  relation: "above",
  additional: 0,
  additionalAtZero: 0,
  bound: "pre_reset",
  window: "minute",
  bindingAt: now - 86_400_000,
} as const;
const view: Gauges = {
  providers: [
    estimate,
    {
      provider: "claude",
      state: "unavailable",
      observedAt: now,
      accounts: { measured: 9, unknown: 1 },
    },
    { provider: "other", state: "waiting", observedAt: null },
  ],
};

const world = (
  pool: typeof configured,
  override?: Effect.Effect<unknown, CallFailed>,
  answer: Gauges = view,
  input: typeof teamGauges.input.Type = {}
) => {
  const asked: unknown[] = [];
  const layer = serve(teamGaugesLive, gaugesLive(Effect.succeed(answer))).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        name: "gateway",
        caller: { worker: "browser:console-1" },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== gauges.id) {
            return proceed;
          }
          asked.push(payload);
          return override ?? proceed;
        },
      })
    )
  );
  return {
    asked,
    read: call(undecoded(teamGauges), input).pipe(Effect.provide(layer)),
  };
};

test("the console gets the same projection and withheld rows as the current pool", async () => {
  const { read, asked } = world(configured);
  assert.equal(teamGauges.callers, "app");
  assert.equal(teamGauges.readOnly, true);
  const { internal } = teamGauges;
  assert.equal(internal, true);
  assert.deepEqual(await Effect.runPromise(read), view);
  assert.deepEqual(asked, [{}]);
});

test("speed and subscription counts are opt-in on both sides of the strict gateway decoder", async () => {
  const fast = { providers: [{ ...estimate, speed: 3, subscriptions: 4 }] };
  const ordinary = { providers: [estimate] };
  const current = world(configured, undefined, fast, {
    speed: true,
    subscriptions: true,
  });
  assert.deepEqual(await Effect.runPromise(current.read), fast);
  assert.deepEqual(current.asked, [{ speed: true, subscriptions: true }]);
  await Promise.all(
    (["speed", "subscriptions"] as const).map(async (option) => {
      const only = world(configured, undefined, fast, { [option]: true });
      assert.deepEqual(await Effect.runPromise(only.read), {
        providers: [{ ...estimate, [option]: option === "speed" ? 3 : 4 }],
      });
    })
  );
  const previousPage = world(configured, Effect.succeed(fast));
  assert.deepEqual(await Effect.runPromise(previousPage.read), ordinary);
  assert.deepEqual(previousPage.asked, [{}]);
  const previousGateway = call(undecoded(gauges), {}).pipe(
    Effect.provide(
      serve(gaugesLive(Effect.succeed(fast))).pipe(
        Layer.provideMerge(
          testLayer({ name: "watch", caller: { worker: "gateway" } })
        )
      )
    )
  );
  assert.deepEqual(await Effect.runPromise(previousGateway), ordinary);
  const older = world(configured, undefined, ordinary, {
    speed: true,
    subscriptions: true,
  });
  assert.deepEqual(await Effect.runPromise(older.read), ordinary);
});

test("only a live speed reader receives the comparison failure", async () => {
  const ordinary = { providers: [estimate] };
  const live = { ...ordinary, projectedAt: now };
  const unavailable = { ...live, speedUnavailable: true as const };
  const read = async (input: typeof teamGauges.input.Type) =>
    await Effect.runPromise(
      world(configured, undefined, unavailable, input).read
    );
  assert.deepEqual(await read({ live: true, speed: true }), unavailable);
  assert.deepEqual(await read({ live: true }), live);
  assert.deepEqual(await read({ speed: true }), ordinary);
  assert.deepEqual(await read({}), ordinary);
});

test("only unavailable rows carry a known explanation and older answers need none", async () => {
  const rows = Object.values(quotaReasons).map((reason) => ({
    provider: "claude",
    observedAt: null,
    state: "unavailable" as const,
    reason,
  }));
  await Promise.all(
    [{ providers: rows }, view].map(async (answer) => {
      const { read } = world(configured, undefined, answer);
      assert.deepEqual(await Effect.runPromise(read), answer);
    })
  );
  await Promise.all(
    [
      { ...rows[0], reason: "unrecognized text" },
      { ...estimate, reason: quotaReasons.model },
      { ...estimate, speed: 1 },
      { ...estimate, speed: 2.1 },
      { ...estimate, speed: 11 },
      { ...estimate, subscriptions: 0 },
      { ...estimate, subscriptions: 1.5 },
    ].map(async (row) => {
      const { read } = world(configured, Effect.succeed({ providers: [row] }));
      const failure = await Effect.runPromise(Effect.flip(read));
      assert.ok(failure instanceof UnexpectedTeamAnswer);
      assert.ok(!JSON.stringify(failure).includes("unrecognized text"));
    })
  );
});

test("a personal gateway reads no gauges", async () => {
  const { read, asked } = world(notConfigured);
  assert.ok(
    (await Effect.runPromise(Effect.flip(read))) instanceof TeamNotConfigured
  );
  assert.deepEqual(asked, []);
});

test("the pass-through refuses extra fields, invented precision and numbers on withheld rows", async () => {
  const answers = [
    { ...view, extra: true },
    { ...view, enrollment: "unobserved" },
    { providers: [], enrollment: "unknown words" },
    { providers: [{ ...estimate, account: "unexpected" }] },
    { providers: [{ ...estimate, weeks: 1 }] },
    { providers: [{ ...estimate, sparePercent: 31.5 }] },
    { providers: [{ ...estimate, state: "learning" }] },
    { providers: [{ ...view.providers[1], sparePercent: 0 }] },
  ];
  await Promise.all(
    answers.map(async (answer) => {
      const { read } = world(configured, Effect.succeed(answer));
      assert.ok(
        (await Effect.runPromise(Effect.flip(read))) instanceof
          UnexpectedTeamAnswer
      );
    })
  );
});

test("a failed projection returns fixed words", async () => {
  const { read } = world(
    configured,
    Effect.fail(
      new CallFailed({
        functionId: gauges.id,
        code: "busy",
        message: "unexpected source words",
      })
    )
  );
  const failure = await Effect.runPromise(Effect.flip(read));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.message, "Pool capacity unavailable.");
});

// Use the previous wire decoder against the new handler. An unknown
// reason must be a failed read, never a result or a busy signal.
const option = Schema.optionalKey(Schema.Literal(true));
const recentOptions = Schema.Struct({
  bounds: option,
  live: option,
  speed: option,
});
// Watch before it could say that an account is missing.
const recent = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: Schema.StructWithRest(recentOptions, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(recentOptions.fields)))
    .pipe(Schema.decodeTo(recentOptions)),
  output: gauges.output,
  error: gauges.error,
  internal: true,
  readOnly: true,
});
const optionsBefore = Schema.Struct({
  accounts: option,
  ...recentOptions.fields,
});
// Watch before it could keep an account apart.
const beforeApart = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: Schema.StructWithRest(optionsBefore, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(optionsBefore.fields)))
    .pipe(Schema.decodeTo(optionsBefore)),
  output: gauges.output,
  error: gauges.error,
  internal: true,
  readOnly: true,
});
const optionsBeforeLarge = Schema.Struct({
  apart: option,
  ...optionsBefore.fields,
});
// Watch before it could estimate the dial of a pool with large requests.
const beforeLarge = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: Schema.StructWithRest(optionsBeforeLarge, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(optionsBeforeLarge.fields)))
    .pipe(Schema.decodeTo(optionsBeforeLarge)),
  output: gauges.output,
  error: gauges.error,
  internal: true,
  readOnly: true,
});
const optionsBeforeGaps = Schema.Struct({
  largeRequests: option,
  ...optionsBeforeLarge.fields,
});
// Watch before it could tell missing minutes from refused work.
const beforeGaps = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: Schema.StructWithRest(optionsBeforeGaps, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(optionsBeforeGaps.fields)))
    .pipe(Schema.decodeTo(optionsBeforeGaps)),
  output: gauges.output,
  error: gauges.error,
  internal: true,
  readOnly: true,
});
const optionsBeforeSeveral = Schema.Struct({
  gaps: option,
  ...optionsBeforeGaps.fields,
});
// Watch before it could say that a reading no account has room for can be several requests.
const beforeSeveral = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: Schema.StructWithRest(optionsBeforeSeveral, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(optionsBeforeSeveral.fields)))
    .pipe(Schema.decodeTo(optionsBeforeSeveral)),
  output: gauges.output,
  error: gauges.error,
  internal: true,
  readOnly: true,
});
const previous = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: EmptyDashboardInput,
  output: gauges.output,
  error: Schema.Struct({
    _tag: Schema.Literal("GaugeFailure"),
    reason: Schema.Literals(["refused", "busy", "unavailable"]),
  }),
  internal: true,
  readOnly: true,
});

for (const mode of ["legacy", "redacted"]) {
  test(`a ${mode} Watch that rejects the speed option still serves the ordinary projection once`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    let reads = 0;
    const asked: unknown[] = [];
    const old = implement(previous, () =>
      Effect.sync(() => {
        reads += 1;
        return view;
      })
    );
    const result = await Effect.runPromise(
      call(teamGauges, { speed: true, subscriptions: true }).pipe(
        Effect.provide(
          serve(teamGaugesLive, old).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
                intercept: ({ functionId, payload }, proceed) => {
                  if (functionId === gauges.id) {
                    asked.push(payload);
                  }
                  return proceed;
                },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [{ speed: true, subscriptions: true }, {}]);
    assert.equal(reads, 1);
  });

  test(`a ${mode} Watch that does not know large requests keeps every older option`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const input = { accounts: true, apart: true, live: true } as const;
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      call(teamGauges, { ...input, largeRequests: true }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            implement(beforeLarge, (received) =>
              Effect.sync(() => {
                asked.push(received);
                return view;
              })
            )
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [input]);
  });

  test(`a ${mode} Watch that does not know missing minutes keeps every older option`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const input = {
      accounts: true,
      apart: true,
      largeRequests: true,
      live: true,
    } as const;
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      call(teamGauges, { ...input, gaps: true }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            implement(beforeGaps, (received) =>
              Effect.sync(() => {
                asked.push(received);
                return view;
              })
            )
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [input]);
  });

  test(`a ${mode} Watch that does not know several requests in one reading keeps every older option`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const input = {
      accounts: true,
      apart: true,
      gaps: true,
      largeRequests: true,
      live: true,
    } as const;
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      call(teamGauges, { ...input, severalRequests: true }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            implement(beforeSeveral, (received) =>
              Effect.sync(() => {
                asked.push(received);
                return view;
              })
            )
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [input]);
  });

  test(`a ${mode} Watch that does not know accounts kept apart keeps every older option`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const input = { accounts: true, bounds: true, live: true } as const;
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      call(teamGauges, { ...input, apart: true }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            implement(beforeApart, (received) =>
              Effect.sync(() => {
                asked.push(received);
                return view;
              })
            )
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [input]);
  });

  test(`a ${mode} Watch that does not know missing accounts keeps every older option`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const input = { bounds: true, live: true, speed: true } as const;
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      call(teamGauges, { ...input, accounts: true }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            implement(recent, (received) =>
              Effect.sync(() => {
                asked.push(received);
                return view;
              })
            )
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(result, view);
    assert.deepEqual(asked, [input]);
  });

  test(`a ${mode} gauge deadline remains unavailable to an older reader`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const oldRead = call(previous, {}).pipe(
      Effect.match({
        onFailure: (failure) =>
          failure._tag === "GaugeFailure" ? failure.reason : "unavailable",
        onSuccess: () => "shown",
      }),
      Effect.provide(
        serve(gaugesLive(Effect.never, "10 millis")).pipe(
          Layer.provideMerge(
            testLayer({ name: "watch", caller: { worker: "gateway" } })
          )
        )
      )
    );
    assert.equal(await Effect.runPromise(oldRead), "unavailable");
  });
  test(`a ${mode} dashboard can distinguish a monitor holding the slot from a deadline`, async () => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const slot = readSlot();
    const read = call(teamGauges, {}).pipe(Effect.flip);
    const result = await Effect.runPromise(
      Effect.gen(function* contend() {
        const busy = yield* slot.monitor(read);
        const timeout = yield* read;
        return [busy, timeout];
      }).pipe(
        Effect.provide(
          serve(
            teamGaugesLive,
            gaugesLive(Effect.never, "10 millis", slot)
          ).pipe(
            Layer.provide(configured),
            Layer.provideMerge(
              testLayer({
                name: "gateway",
                caller: { worker: "browser:console-1" },
              })
            )
          )
        )
      )
    );
    assert.deepEqual(
      result.map((failure) => {
        assert.ok(failure instanceof GaugeRetry);
        return failure.reason;
      }),
      ["busy", "timeout"]
    );
  });
}

test("figures without every account reach only a reader that can say so", async () => {
  const accounts = { measured: 3, unknown: 1 };
  const partial: Gauges = {
    providers: [{ ...estimate, accounts, upperBound: true }],
  };
  const read = async (input: typeof teamGauges.input.Type) =>
    await Effect.runPromise(world(configured, undefined, partial, input).read);
  assert.deepEqual(await read({ accounts: true, bounds: true }), partial);
  const older = [{}, { bounds: true }, { accounts: true }] as const;
  for (const answer of await Promise.all(older.map(read))) {
    assert.deepEqual(answer, {
      providers: [
        { accounts, observedAt: now, provider: "codex", state: "unavailable" },
      ],
    });
  }
});

test("figures beside an account kept apart reach only a reader that can say so", async () => {
  const partial: Gauges = { providers: [{ ...estimate, apart: 1 }] };
  const read = async (input: typeof teamGauges.input.Type) =>
    await Effect.runPromise(world(configured, undefined, partial, input).read);
  assert.deepEqual(await read({ apart: true }), partial);
  assert.deepEqual(await read({ accounts: true, bounds: true }), {
    providers: [{ observedAt: now, provider: "codex", state: "unavailable" }],
  });
});

test("a bound reaches only a reader that asked for it, even with an eager newer source", async () => {
  const partial: Gauges = { providers: [{ ...estimate, upperBound: true }] };
  const current = world(configured, undefined, partial, { bounds: true });
  assert.deepEqual(await Effect.runPromise(current.read), partial);
  assert.deepEqual(current.asked, [{ bounds: true }]);
  const old = [undefined, Effect.succeed(partial)].map(
    (override) => world(configured, override, partial, { speed: true }).read
  );
  for (const answer of await Effect.runPromise(Effect.all(old))) {
    assert.deepEqual(answer, {
      providers: [{ provider: "codex", state: "unavailable", observedAt: now }],
    });
  }
});
