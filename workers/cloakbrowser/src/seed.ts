// The installation's device seed: CloakBrowser derives the device it presents (GPU, screen, fonts)
// from `--fingerprint=<seed>`, so one seed made once keeps sites seeing the same device after every
// restart. A new seed at each launch would be a new device each time. Kept in the worker's `state`
// scope; never changed once made, and one that is not a seed is replaced.
//
// A machine that ran CloakBrowser before this worker has a seed already, which its signed-in profile
// belongs to: CLOAKBROWSER_SEED_FILE names the file. The worker then starts from that one, and while
// the two are not the same it hands out nothing, since a browser started with the other would be a
// new device to every site.
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";
import { KeyValueStore } from "effect/persistence";

const KEY = "seed";
const SEED = /^[1-9][0-9]{4}$/u;

/** Whether a stored value is a seed: five digits, 10000 to 99999. */
export const isSeed = (value: string | undefined): value is string =>
  value !== undefined && SEED.test(value);

/** The seed kept here is not the machine's: neither is said, and neither is changed. */
export class SeedDiffers extends Schema.TaggedError<SeedDiffers>()(
  "SeedDiffers",
  {}
) {}

/** The seed the machine had before this worker, when it names one. */
export const MachineSeed = Context.Reference<Option.Option<string>>(
  "cloakbrowser/MachineSeed",
  { defaultValue: () => Option.none() }
);

/** The seed in the file CLOAKBROWSER_SEED_FILE names: one that holds none stops the worker at start. */
export const machineSeed = Effect.gen(function* read() {
  const named = (yield* Config.String("CLOAKBROWSER_SEED_FILE").pipe(
    Config.withDefault("")
  )).trim();
  if (named === "") {
    return Option.none();
  }
  const held = yield* Effect.tryPromise(
    async () => await readFile(named, "utf-8")
  ).pipe(
    Effect.map((text) => text.trim()),
    Effect.orElseSucceed(() => "")
  );
  return isSeed(held)
    ? Option.some(held)
    : yield* Effect.die(
        new Error(
          "CLOAKBROWSER_SEED_FILE must name a readable file holding a device seed, five digits from 10000 to 99999"
        )
      );
});

export const machineSeedLayer = Layer.effect(MachineSeed, machineSeed);

/** Made once per process, so two first launches at once make one seed. */
const making = Semaphore.makeUnsafe(1);

/** The seed when it is the machine's too, or the machine names none. */
const agreed = Effect.fnUntraced(function* agreed(stored: string) {
  const machine = yield* MachineSeed;
  return Option.isNone(machine) || machine.value === stored
    ? stored
    : yield* new SeedDiffers();
});

/** The seed, made or taken from the machine and stored the first time. */
export const deviceSeed = making.withPermits(1)(
  Effect.gen(function* seed() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const stored = yield* kv.get(KEY);
    if (isSeed(stored)) {
      return yield* agreed(stored);
    }
    const machine = yield* MachineSeed;
    yield* kv.set(
      KEY,
      Option.getOrElse(machine, () => String(randomInt(10_000, 100_000)))
    );
    // What is stored now, which a second worker may have written in between, is the seed.
    const now = yield* kv.get(KEY);
    return isSeed(now)
      ? yield* agreed(now)
      : yield* Effect.die(new Error("the device seed did not store"));
  })
);

/** Whether the seed exists, without making it: SeedDiffers when it is not the machine's. */
export const hasSeed = Effect.gen(function* has() {
  const kv = yield* KeyValueStore.KeyValueStore;
  const stored = yield* kv.get(KEY);
  if (!isSeed(stored)) {
    return false;
  }
  yield* agreed(stored);
  return true;
});
