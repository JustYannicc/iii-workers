import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { quotaReasons } from "health-contract/forecast-view";
import { gauges } from "health-contract/gauge-source";
import type { Gauges } from "health-contract/gauges";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { onTestFinished, test, vi } from "vitest";

import { gaugesLive } from "../../watch/src/gauges.ts";
import { readSlot } from "../../watch/src/read-slot.ts";
import { teamGaugesLive } from "../src/team/panel-gauges.ts";
import {
  GaugeRetry,
  teamGauges,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/team/panels-contract.ts";
import { notConfigured } from "../src/team/pending-sources.ts";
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
  answer: Gauges = view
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
    read: call(undecoded(teamGauges), {}).pipe(Effect.provide(layer)),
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
const previous = defineFunction({
  id: gauges.id,
  description: gauges.description,
  input: gauges.input,
  output: gauges.output,
  error: Schema.Struct({
    _tag: Schema.Literal("GaugeFailure"),
    reason: Schema.Literals(["refused", "busy", "unavailable"]),
  }),
  internal: true,
  readOnly: true,
});

for (const mode of ["legacy", "redacted"]) {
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
