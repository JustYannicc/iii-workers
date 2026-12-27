// An event that lets its observers ask for some of its calls: what the engine is told of it, which calls
// an observer then gets, and what the worker hears of who asked for what.
import assert from "node:assert/strict";

import { Duration, Effect, Schema, Stream } from "effect";
import { test } from "vitest";

import { observerArgs } from "../src/call.ts";
import { defineFunction, observerAsks, registration } from "../src/contract.ts";
import { fromClient } from "../src/sdk-client.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";

const Args = Schema.Struct({
  places: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Moved = Schema.Struct({ place: Schema.String });
const moved = defineFunction({
  args: observerAsks(
    Args,
    Moved,
    ({ places }, { place }) => places?.includes(place) ?? true
  ),
  description: "Something moved.",
  id: "things::on-moved",
  input: Moved,
  output: Moved,
  private: true,
});

const standing: ReturnType<SdkClient["observers"]>[number] = {
  accepted: async () => {
    await Promise.resolve();
  },
  filters: {},
  reject: () => {
    throw new Error("Nobody refuses an observer here.");
  },
};

type Matches = Parameters<NonNullable<SdkClient["onObservationMatch"]>>[1];

test("the engine learns what may be asked for, and each observer gets what it asked for", async () => {
  const fake = fakeSdk();
  let matches: Matches | undefined;
  const options: unknown[] = [];
  const worker = fromClient(
    {
      ...fake.client,
      observers: () => [
        { ...standing, args: { places: ["home"] } },
        { ...standing, args: { places: 7 } },
        standing,
      ],
      onObservationMatch: (id, wants) => {
        assert.equal(id, moved.id);
        matches = wants;
      },
      registerFunction: (id, handler, given) => {
        options.push(given);
        return fake.client.registerFunction(id, handler, given);
      },
    },
    {
      name: "test-worker",
      reconnects: Stream.never,
      shutdownGrace: Duration.zero,
    }
  );
  await Effect.runPromise(
    Effect.scoped(
      worker.register(
        moved.id,
        async () => await Promise.resolve({}),
        registration(moved)
      )
    )
  );
  const [given] = options;
  assert.ok(Schema.is(Schema.Struct({ args_format: Schema.Unknown }))(given));
  // A function is nothing the engine takes.
  assert.equal(Object.hasOwn(given, "wants"), false);
  const gets = (args: Parameters<Matches>[0]["args"], place: string) =>
    matches?.({ args }, { input: { place } });
  assert.equal(gets({ places: ["home"] }, "home"), true);
  assert.equal(gets({ places: ["home"] }, "work"), false);
  assert.equal(gets({}, "work"), true);
  const asked = await Effect.runPromise(
    observerArgs(moved, Args).pipe(Effect.provideService(IIIWorker, worker))
  );
  assert.deepEqual(asked, [{ places: ["home"] }, {}]);
});

test("an event that lets nobody ask says nothing of it", () => {
  const plain = defineFunction({
    description: "Something moved.",
    id: "things::on-other",
    input: Moved,
    output: Moved,
    private: true,
  });
  assert.equal(Object.hasOwn(registration(plain), "args_format"), false);
});
