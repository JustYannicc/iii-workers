// The installation's device seed: CloakBrowser derives the device it presents (GPU, screen, fonts)
// from `--fingerprint=<seed>`, so one seed made once keeps sites seeing the same device after every
// restart. A new seed at each launch would be a new device each time. Kept in the worker's `state`
// scope; never changed once made, and one that is not a seed is replaced.
import { randomInt } from "node:crypto";

import { Effect, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";

const KEY = "seed";
const SEED = /^[1-9][0-9]{4}$/u;

/** Whether a stored value is a seed: five digits, 10000 to 99999. */
export const isSeed = (value: string | undefined): value is string =>
  value !== undefined && SEED.test(value);

/** Made once per process, so two first launches at once make one seed. */
const making = Semaphore.makeUnsafe(1);

/** The seed, made and stored the first time. */
export const deviceSeed = making.withPermits(1)(
  Effect.gen(function* seed() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const stored = yield* kv.get(KEY);
    if (isSeed(stored)) {
      return stored;
    }
    yield* kv.set(KEY, String(randomInt(10_000, 100_000)));
    // What is stored now, which a second worker may have written in between, is the seed.
    const now = yield* kv.get(KEY);
    return isSeed(now)
      ? now
      : yield* Effect.die(new Error("the device seed did not store"));
  })
);

/** Whether the seed exists, without making it. */
export const hasSeed = Effect.gen(function* has() {
  const kv = yield* KeyValueStore.KeyValueStore;
  return isSeed(yield* kv.get(KEY));
});
