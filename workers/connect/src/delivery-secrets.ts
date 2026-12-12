// What connect wrote into a delivered secret, known again without keeping the value: an HMAC
// fingerprint keyed by a secret only connect reads, so the one kept in state says nothing about
// a short key or password to whoever reads state. Connect writes a delivered secret only over what
// it wrote there last.
import { createHmac, randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";

import { TokenStore } from "./token-store.ts";

// Fingerprints are keyed by a secret only connect reads, so the one kept in state says nothing
// about a short key or password to whoever reads state.
// Under connect's own prefix, in one part: never read as an account's sign-in (that takes two).
const FINGERPRINT_KEY = "connect.delivery-fingerprint-key";

const fingerprintKey = Effect.fn("connect.fingerprintKey")(
  function* fingerprintKey() {
    const store = yield* TokenStore;
    const kept = yield* store.read(FINGERPRINT_KEY);
    if (Option.isSome(kept)) {
      return kept.value;
    }
    const made = Redacted.make(randomBytes(32).toString("hex"));
    yield* store.write(FINGERPRINT_KEY, made, Option.none());
    // Whoever wrote it first, that one is the key.
    return Option.getOrElse(yield* store.read(FINGERPRINT_KEY), () => made);
  }
);

export const fingerprintOf = Effect.fn("connect.fingerprint")(
  function* fingerprint(value: Redacted.Redacted) {
    const key = yield* fingerprintKey();
    return createHmac("sha256", Redacted.value(key))
      .update(Redacted.value(value))
      .digest("hex");
  }
);

/** Whether the secret still holds what connect wrote there last. */
export const holdsOurs = Effect.fn("connect.holdsOurs")(
  function* holdsOurs(allowed: {
    readonly secret: string;
    readonly written: string;
  }) {
    const current = yield* (yield* TokenStore).read(allowed.secret);
    return Option.isSome(current) &&
      (yield* fingerprintOf(current.value)) === allowed.written
      ? current
      : Option.none<Redacted.Redacted>();
  }
);
