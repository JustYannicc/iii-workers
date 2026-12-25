// The accounts' readings gateway::capacity::runway takes its pace from, per instance, in iii's
// state: a short list, the newest last, nothing older than twice the pace's hours.
import { Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { TrailPointSchema, trailWith } from "./capacity-trail.ts";
import type { TrailPoint } from "./capacity-trail.ts";
import { CapacitySampleSchema } from "./capacity.ts";
import type { CapacitySample } from "./capacity.ts";

export const CAPACITY_SCOPE = "gateway.capacity";

export const capacityStoreLayer = keyValueStore({ scope: CAPACITY_SCOPE });

const Samples = Schema.Array(CapacitySampleSchema);
const HOUR_MS = 3_600_000;
const NONE: readonly CapacitySample[] = [];

const store = Effect.gen(function* samplesStore() {
  const kv = yield* KeyValueStore.KeyValueStore;
  return KeyValueStore.toSchemaStore(kv, Samples);
});

/** The instance's readings, oldest first; none when there are none yet. */
export const readSamples = (instance: string) =>
  Effect.gen(function* read() {
    const samples = yield* store;
    const found = yield* samples.get(`samples/${instance}`);
    return Option.getOrElse(found, () => NONE);
  });

const trails = Effect.gen(function* trailStore() {
  const kv = yield* KeyValueStore.KeyValueStore;
  return KeyValueStore.toSchemaStore(kv, Schema.Array(TrailPointSchema));
});

const NO_TRAIL: readonly TrailPoint[] = [];

/** One short reading an hour of the last seven days, oldest first; none where it is no trail. */
export const readTrail = (instance: string) =>
  Effect.gen(function* read() {
    const found = yield* (yield* trails).get(`trail/${instance}`);
    return Option.getOrElse(found, () => NO_TRAIL);
  }).pipe(
    // What cannot be read as one is written over with the next hour.
    Effect.catchTag("SchemaError", () => Effect.succeed(NO_TRAIL))
  );

/** Keep the longest limits of a reading for the days to come, once an hour. */
export const keepTrail = (instance: string, sample: CapacitySample) =>
  Effect.gen(function* keep() {
    const kept = yield* readTrail(instance);
    const next = trailWith(kept, sample);
    if (next !== kept) {
      yield* (yield* trails).set(`trail/${instance}`, next);
    }
  });

/** Keep a reading, and drop those older than twice the pace's hours. */
export const keepSample = (
  instance: string,
  sample: CapacitySample,
  paceHours: number
) =>
  Effect.gen(function* keep() {
    const samples = yield* store;
    const kept = yield* readSamples(instance);
    const since = sample.at - 2 * paceHours * HOUR_MS;
    const recent = kept.filter(({ at }) => at >= since && at < sample.at);
    yield* samples.set(`samples/${instance}`, [...recent, sample]);
  });
