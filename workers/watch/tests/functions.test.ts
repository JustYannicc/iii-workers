import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { runway } from "../src/contracts.ts";
import { runwayLive } from "../src/functions.ts";
import { ProjectInput } from "../src/report.ts";
import { estimateBurn } from "../src/runway.ts";
import { minute, route, start } from "./claude-data.ts";

const simulate = async (input: typeof runway.json.input.Type) =>
  await Effect.runPromise(
    call(runway, input).pipe(
      Effect.provide(
        serve(runwayLive).pipe(Layer.provideMerge(testLayer({ name: "watch" })))
      )
    )
  );

test.each([
  { model: "claude-sonnet-4-6", state: "learning" },
  { model: "claude-opus-4-6", state: "exhausted" },
])(
  "runway applies an empty Opus week to the right family ($model)",
  async ({ model, state }) => {
    const reading = route(start, [1000, 1000, 10_000], "a", model);
    const input = Schema.decodeUnknownSync(runway.json.input)({
      history: [{ at: start, routes: [reading] }],
      now: start,
      provider: "claude",
    });
    assert.equal(
      input.history[0]?.routes[0]?.windows[2]?.claudeWindow,
      "seven_day_opus"
    );
    const result = await simulate(input);
    assert.equal(result.state, state);
    assert.equal(result.exhaustionAt, state === "exhausted" ? start : null);
  }
);

const subscription = (
  account: string,
  quota: number,
  rate: number,
  held: number
) => ({
  ...route(start, [], account),
  provider: "example",
  model: "model",
  windows: [
    { kind: "quota", unit: "tokens", remaining: quota, reserved: 0 },
    { kind: "rate", unit: "requests", remaining: rate, reserved: held },
  ].map((w) => ({
    ...w,
    bucket: `${account}-${w.kind}`,
    cadence: "fixed",
    limit: 100,
    observedAt: start,
    periodMs: minute,
    resetAt: start + minute,
    shared: false,
  })),
});

test.each([
  { requests: 0, reserved: 0, state: "exhausted" },
  { requests: 1, reserved: 1, state: "exhausted" },
  { requests: 1, reserved: 0, state: "learning" },
])(
  "runway checks a peer's rate window with $requests requests left and $reserved reserved",
  async ({ requests, reserved, state }) => {
    const routes = [
      subscription("a", 0, 100, 0),
      subscription("b", 100, requests, reserved),
    ];
    const input = Schema.decodeUnknownSync(runway.json.input)({
      history: [{ at: start, routes }],
      now: start,
      provider: "example",
    });
    const result = await simulate(input);
    assert.equal(result.state, state);
  }
);

test.each([
  { tokens: 0, state: "exhausted" },
  { tokens: 1, state: "healthy" },
])(
  "a request refill cannot mask a weekly token balance of $tokens",
  async ({ tokens, state }) => {
    const slot = subscription("a", tokens, 99, 0);
    const history = Array.from({ length: 61 }, (_, index) => {
      const at = start + index * minute;
      const requestReset = start + (index < 30 ? 30 : 90) * minute;
      const week = 7 * 24 * 60 * minute;
      const windows = slot.windows.map((w) => ({
        ...w,
        observedAt: at,
        periodMs: w.kind === "quota" ? week : 60 * minute,
        resetAt: w.kind === "quota" ? start + week : requestReset,
      }));
      return { at, routes: [{ ...slot, observedAt: at, windows }] };
    });
    const now = start + 60 * minute;
    const input = Schema.decodeUnknownSync(runway.json.input)({
      history,
      now,
      provider: "example",
    });
    const burn = estimateBurn(input.provider, input.history, now);
    assert.equal(burn.learning, false);
    assert.ok((burn.byUnit.requests?.perMinute ?? 0) > 0);
    assert.equal(burn.byUnit.tokens?.perMinute, 0);
    const result = await simulate(input);
    assert.equal(result.state, state);
    assert.equal(result.exhaustionAt, tokens === 0 ? now : null);
  }
);

test("an empty simulation withholds estimates and keeps labels off the wide event", async () => {
  const events: WideEvent[] = [];
  const worker = serve(runwayLive).pipe(
    Layer.provideMerge(
      testLayer({
        name: "watch",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(runway, {
      history: [],
      now: 3_600_000,
      provider: "opaque-canary",
    }).pipe(Effect.provide(worker))
  );
  assert.equal(result.exhaustionAt, null);
  assert.equal(result.deficit, null);
  assert.equal(events.length, 1);
  assert.ok(!JSON.stringify(events).includes("opaque-canary"));
});

test("team additions are bounded positive counts", () => {
  const accepts = Schema.is(ProjectInput);
  assert.ok(accepts({ teamSizes: [] }));
  assert.ok(accepts({ teamSizes: [1, 10] }));
  for (const teamSizes of [
    [0],
    [-1],
    [1.5],
    [Number.NaN],
    Array.from({ length: 25 }, () => 1),
  ]) {
    assert.ok(!accepts({ teamSizes }));
  }
});
