/* oxlint-disable max-classes-per-file -- the test needs declared and undeclared errors and a service. */
// Type-level checks: `pnpm typecheck` fails when one of these compiles differently.

import { Context, Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import type { CallOptions } from "../src/call.ts";
import { defineFunction, implement, serve, testLayer } from "../src/index.ts";

export const jsonMetadataCallOptions: CallOptions = {
  metadata: { note: "JSON metadata remains accepted" },
};

export const nonJsonMetadataCallOptions: CallOptions = {
  // @ts-expect-error CallOptions.metadata remains JSON.
  metadata: Symbol("metadata must retain its JSON type"),
};

class Declared extends Schema.TaggedError<Declared>()("Declared", {}) {}
class Undeclared extends Schema.TaggedError<Undeclared>()("Undeclared", {}) {}
class Clock extends Context.Service<Clock, { readonly now: number }>()(
  "types/Clock"
) {}

const strict = defineFunction({
  description: "Fails only with Declared.",
  error: Declared,
  id: "types::strict",
  input: Schema.String,
  output: Schema.String,
});
const total = defineFunction({
  description: "Never fails.",
  id: "types::total",
  input: Schema.String,
  output: Schema.String,
});
const shaped = defineFunction({
  description: "Returns two fields.",
  id: "types::shaped",
  input: Schema.String,
  output: Schema.Struct({ a: Schema.String, b: Schema.Int }),
});

const failsDeclared = () => Effect.fail(new Declared());
const failsUndeclared = () => Effect.fail(new Undeclared());
// @effect-diagnostics-next-line globalErrorInEffectFailure:off -- the plain Error the contract must refuse
const failsPlain = () => Effect.fail(new Error("x"));

export const declared = implement(strict, failsDeclared);
// @ts-expect-error a failure the contract does not declare
// @effect-diagnostics-next-line missingEffectError:off -- a refused failure is the test; @ts-expect-error does not cover Effect's diagnostics (Effect-TS/tsgo#1101)
export const undeclared = implement(strict, failsUndeclared);
// @ts-expect-error a plain Error is not a declared failure either
// @effect-diagnostics-next-line missingEffectError:off -- a refused failure is the test; @ts-expect-error does not cover Effect's diagnostics (Effect-TS/tsgo#1101)
export const plainError = implement(strict, failsPlain);
// @ts-expect-error a contract without `error` takes no failure at all
// @effect-diagnostics-next-line missingEffectError:off -- a refused failure is the test; @ts-expect-error does not cover Effect's diagnostics (Effect-TS/tsgo#1101)
export const anyFailure = implement(total, failsDeclared);

export const fullOutput = implement(shaped, () =>
  Effect.succeed({ a: "x", b: 1 })
);
// @ts-expect-error an output missing a required field
export const missingField = implement(shaped, () => Effect.succeed({ a: "x" }));
// @ts-expect-error an output of the wrong type
export const wrongOutput = implement(total, () => Effect.succeed(1));

const needsClock = implement(total, () =>
  Effect.map(Effect.service(Clock), ({ now }) => String(now))
);
// serve asks for what its handlers need: without Clock, the layer is incomplete.
const served = serve(needsClock).pipe(Layer.provide(testLayer()));
export const complete: Layer.Layer<never> = served.pipe(
  Layer.provide(Layer.succeed(Clock, { now: 1 }))
);
// @ts-expect-error Clock is still needed
// @effect-diagnostics-next-line missingLayerContext:off -- the missing Clock is the test; @ts-expect-error does not cover Effect's diagnostics (Effect-TS/tsgo#1101)
export const incomplete: Layer.Layer<never> = served;

test("type-level checks compile as expected", () => {});
