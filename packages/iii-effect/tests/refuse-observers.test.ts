// A worker that refuses the observers of its event: over the SDK, whose hook and late rejection a
// stand-in plays as iii-sdk 0.28 does, and on testLayer.
import assert from "node:assert/strict";

import { Duration, Effect, Schema, Stream } from "effect";
import { ObserveRejection } from "iii-sdk";
import { test } from "vitest";

import {
  defineFunction,
  isObserved,
  observe,
  refuseObservers,
  testLayer,
} from "../src/index.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";

const OFF = { code: "SWITCHED_OFF", message: "it is off: switch it on" };
const EVENT = "orders::on-placed";
const event = defineFunction({
  description: "An order was placed.",
  id: EVENT,
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
  private: true,
});

type Hook = Parameters<SdkClient["onObserverAdded"]>[1];
type Hosted = Parameters<Hook>[0];

/** A client whose host is asked for observers one by one, as the engine hands them on. */
const hosting = () => {
  const hooks = new Map<string, Hook>();
  const active = new Map<string, Hosted>();
  const states = new Map<string, string>();
  const everActive = new Set<string>();
  let hooked = 0;
  const client: SdkClient = {
    ...fakeSdk().client,
    observers: () => [...active.values()],
    onObserverAdded: (id, hook) => {
      hooked += 1;
      hooks.set(id, hook);
    },
  };
  return {
    /** An observer comes; `between` happens after the hook let it in and before it is active. */
    add: async (name: string, between?: () => Promise<void>) => {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      const one: Hosted = {
        accepted: async () => {
          await promise;
        },
        filters: {},
        reject: (code, message) => {
          active.delete(name);
          states.set(name, `${code}: ${message}`);
        },
      };
      try {
        hooks.get(EVENT)?.(one);
      } catch (error) {
        assert.ok(error instanceof ObserveRejection);
        states.set(name, `${error.code}: ${error.message}`);
        return;
      }
      await between?.();
      active.set(name, one);
      states.set(name, "active");
      everActive.add(name);
      resolve(undefined);
      await one.accepted();
    },
    everActive,
    hooked: () => hooked,
    states,
    worker: fromClient(client, {
      name: "orders",
      reconnects: Stream.never,
      shutdownGrace: Duration.zero,
    }),
  };
};
const REFUSED = `${OFF.code}: ${OFF.message}`;

test("observers are refused with the sentence while it stands, and taken once it is lifted", async () => {
  const { add, everActive, hooked, states, worker } = hosting();
  const refuse = async (refusal: typeof OFF | undefined) => {
    await Effect.runPromise(
      refuseObservers(event, refusal).pipe(
        Effect.provideService(IIIWorker, worker)
      )
    );
  };
  await refuse(OFF);
  await add("early");
  assert.equal(states.get("early"), REFUSED);
  // Turned away at the door, not let in and dropped.
  assert.ok(!everActive.has("early"));
  await refuse(undefined);
  await add("later");
  assert.equal(states.get("later"), "active");
  // Not taken back by itself.
  assert.equal(states.get("early"), REFUSED);
  await refuse(OFF);
  assert.equal(states.get("later"), REFUSED);
  // One hook for a function, however often it is switched.
  assert.equal(hooked(), 1);
});

test("an observer let in just before it is refused is dropped once it is active", async () => {
  const { add, states, worker } = hosting();
  await Effect.runPromise(worker.refuseObservers(EVENT, undefined));
  await add("between", async () => {
    await Effect.runPromise(worker.refuseObservers(EVENT, OFF));
  });
  assert.equal(states.get("between"), REFUSED);
});

test("testLayer shows a refusal: to who observes, and to the worker itself", async () => {
  const program = Effect.gen(function* refuseAndLift() {
    assert.equal(yield* isObserved(event), true);
    yield* refuseObservers(event, OFF);
    assert.equal(yield* isObserved(event), false);
    const refused = yield* Effect.flip(observe(event, "orders::ship"));
    assert.deepEqual([refused.code, refused.message], [OFF.code, OFF.message]);
    // Another function's observers are none of its business.
    yield* observe("orders::on-shipped", "orders::ship");
    yield* refuseObservers(event, undefined);
    yield* observe(event, "orders::ship");
    assert.equal(yield* isObserved(event), true);
  });
  await Effect.runPromise(
    Effect.scoped(program).pipe(
      Effect.provide(testLayer({ observed: (id) => id === EVENT }))
    )
  );
});
