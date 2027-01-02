import assert from "node:assert/strict";

import { Clock, Effect, Layer, Schema } from "effect";
import { call, CallFailed, memoryState, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { privateAccessors } from "iii-effect/private-state";
import { stateSwap } from "iii-effect/state";

import {
  lookAtPrices,
  priceNews,
  priceWatchStatus,
  unwatchPrice,
  watchPrice,
} from "../src/contracts.ts";
import type { WatchedTrip } from "../src/contracts.ts";
import { priceWatching } from "../src/price-watch.ts";
import { settings } from "../src/settings.ts";
import { envelope, offer, trip } from "./fixtures.ts";

const hour = 3_600_000;
let now = Date.parse("2096-01-01T00:00:00Z");
const nanos = () => BigInt(now) * 1_000_000n;
const clock: Clock.Clock = {
  currentTimeMillis: Effect.sync(() => now),
  currentTimeMillisUnsafe: () => now,
  currentTimeNanos: Effect.sync(nanos),
  currentTimeNanosUnsafe: nanos,
  monotonicTimeNanos: Effect.sync(nanos),
  monotonicTimeNanosUnsafe: nanos,
  sleep: () => Effect.never,
};
export const advance = (hours: number, minutes = 0) => {
  now += hours * hour + minutes * 60_000;
};
export const instant = () => new Date(now).toISOString();
export const begin = (watch_id = "one", fields: Partial<WatchedTrip> = {}) =>
  call(watchPrice, {
    watch_id,
    expires_at: new Date(now + 20 * 24 * hour).toISOString(),
    thing: { ...trip, under: 150, ...fields },
  });
export const status = (watch_id = "one") =>
  call(priceWatchStatus, { watch_id });
export const stop = (watch_id = "one") => call(unwatchPrice, { watch_id });
export const pass = call(lookAtPrices, {});

const { swap } = privateAccessors("flights", Schema.Unknown);
const readSwap = Schema.decodeUnknownSync(stateSwap.output);
const fromEvent = Schema.decodeUnknownSync(priceNews.input);

interface World {
  reply: object;
  observed: boolean;
  loseAnswer: boolean;
}

const failed = (functionId: string) =>
  new CallFailed({ code: "TIMEOUT", functionId, message: "hidden" });

export const prices = () => {
  const sent: unknown[] = [];
  const logs: unknown[] = [];
  const told: string[][] = [];
  const events: unknown[] = [];
  const world: World = {
    reply: envelope([{ ...offer, price: 180 }]),
    observed: true,
    loseAnswer: false,
  };
  const current = { ...Schema.decodeUnknownSync(settings.schema)({}) };
  const memory = memoryState();
  const state: MemoryState = (id, payload) => {
    const result = memory(id.replace(/^flights::/u, ""), payload);
    return id === swap.id && result
      ? { value: { ...readSwap(result.value), durable: true } }
      : result;
  };

  // Each run starts a fresh adapter with the same state, including its search reservations.
  const run = async <A, E>(body: Effect.Effect<A, E, IIIWorker>) => {
    const worker = priceWatching().layer.pipe(
      Layer.provide(settings.of(current)),
      Layer.provideMerge(
        testLayer({
          state,
          name: "flights",
          onEvent: (event) => {
            logs.push(event);
          },
          observers: (id) =>
            id === priceNews.id && world.observed
              ? [{ "input.watch_id": { $in: ["one", "two"] } }]
              : [],
          intercept: ({ functionId, payload, dispatch }, proceed) => {
            if (functionId === "mcp::kiwi::search-flight") {
              sent.push(payload);
              return world.reply instanceof CallFailed
                ? Effect.fail(world.reply)
                : Effect.succeed(world.reply);
            }
            if (functionId === swap.id && world.loseAnswer && sent.length > 0) {
              return Effect.fail(failed(functionId));
            }
            if (functionId === priceNews.id) {
              assert.equal(dispatch, "remote");
              assert.doesNotMatch(
                JSON.stringify(payload),
                /CDG|LIS|2096-|under"|price|CHF|XY42|bookingUrl|hidden/u
              );
              const event = fromEvent(payload);
              events.push(payload);
              told.push(event.items.map(({ kind }) => kind));
            }
            return proceed;
          },
        })
      ),
      Layer.provide(Layer.succeed(Clock.Clock, clock))
    );
    const result = await Effect.runPromise(body.pipe(Effect.provide(worker)));
    assert.doesNotMatch(
      JSON.stringify(logs),
      /CDG|LIS|2096-|29\/02\/2096|hidden|XY42/u
    );
    return result;
  };
  const priced = (price: number) =>
    Effect.gen(function* nextPrice() {
      advance(12, 1);
      world.reply = envelope([{ ...offer, price }]);
      yield* pass;
    });
  return { current, events, priced, run, sent, told, world };
};
