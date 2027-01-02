// Old versions kept the owner of each shared browser profile by data centre. The record
// cannot prove who signed in to a private tab. Never import it into a website account.
import { Effect, Layer, Schedule } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

export const forgetOldOwners = Effect.gen(function* forget() {
  const store = yield* KeyValueStore.KeyValueStore;
  if ((yield* store.size) === 0) {
    return false;
  }
  yield* store.clear;
  yield* Effect.logInfo(
    "Forgot the previous Zoho People website sign-ins. Sign in again on Connections."
  );
  return true;
}).pipe(Effect.provide(keyValueStore({ scope: "zoho-people.web" })));

export const cleanup = Layer.effectDiscard(
  forgetOldOwners.pipe(
    Effect.retry({ schedule: Schedule.spaced("5 seconds") }),
    Effect.forkScoped
  )
);
