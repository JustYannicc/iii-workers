// How long a press waits for a read that never ends (ui/src/as-shown.ts).
import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";

import { asShown } from "../../ui/src/as-shown.ts";
import type { SaidHere } from "../../ui/src/failure-words.ts";

it.effect(
  "a press whose read never ends says so after half a minute, and does nothing",
  () =>
    Effect.gen(function* neverEnds() {
      const list = Atom.make(
        AsyncResult.success<string, SaidHere>("seen", { waiting: true })
      );
      const press = yield* asShown(
        list,
        (seen) => seen,
        "nothing was done"
      ).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("29 seconds");
      assert.equal(press.pollUnsafe(), undefined);
      yield* TestClock.adjust("1 second");
      const { message } = yield* Fiber.join(press);
      assert.equal(
        message,
        "The accounts couldn't be read again, so nothing was done. Try again."
      );
    }).pipe(
      Effect.provideService(AtomRegistry.AtomRegistry, AtomRegistry.make())
    )
);
