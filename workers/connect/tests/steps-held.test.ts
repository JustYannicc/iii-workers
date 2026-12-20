// A sign-in a worker drives is held 30 minutes from its start at most, however its steps go, and
// connect::steps::step registers unobservable, since its input can hold a password and its answer
// a QR code or a code that works as a sign-in while it lives.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { serve } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { test } from "vitest";

import {
  HELD_MS,
  StepSignIns,
  stepSignInsLayer,
} from "../src/steps-sign-ins.ts";
import { stepsStepLive } from "../src/steps.ts";
import { makeWorld } from "./harness.ts";

test("a sign-in is held for 30 minutes from its start, and not a moment longer", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* holding() {
      const signIns = yield* StepSignIns;
      const held = yield* signIns.hold({
        named: false,
        owner: "browser:tab-1|page-aaaaaaaaaaaaaaaa",
        service: "chat-bridge-chat",
        worker: "chat-bridge",
      });
      yield* TestClock.adjust(HELD_MS - 1);
      const before = yield* signIns.get("chat-bridge-chat");
      assert.equal(before, held);
      yield* TestClock.adjust(1);
      const after = yield* signIns.get("chat-bridge-chat");
      assert.equal(after, undefined);
      assert.equal(yield* signIns.isHeld(held), false);
    }).pipe(Effect.provide(Layer.merge(stepSignInsLayer, TestClock.layer())))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(HELD_MS, 30 * 60 * 1000);
});

test("connect::steps::step registers unobservable", async () => {
  const registered = new Map<string, unknown>();
  const recording = Layer.effect(
    IIIWorker,
    Effect.gen(function* record() {
      const worker = yield* IIIWorker;
      return IIIWorker.of({
        ...worker,
        register: (id, handler, registration) => {
          registered.set(id, registration);
          return worker.register(id, handler, registration);
        },
      });
    })
  );
  const made = makeWorld();
  const built = await Effect.runPromiseExit(
    Effect.scoped(
      Layer.build(
        serve(stepsStepLive).pipe(
          Layer.provide(recording),
          Layer.provideMerge(made.layer)
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(built), String(built));
  const shown = Schema.decodeUnknownSync(
    Schema.Struct({ observable: Schema.optionalKey(Schema.Boolean) })
  )(registered.get("connect::steps::step"));
  assert.equal(shown.observable, false);
});
