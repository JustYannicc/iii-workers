import { Effect, Schema } from "effect";

import { requireNoGrantStore } from "../team/grant-recovery.ts";
import type { Drain } from "./account-drain.ts";

export class GrantBlocked extends Schema.TaggedError<GrantBlocked>()(
  "GrantBlocked",
  { reason: Schema.Literals(["grant_open", "store_unavailable"]) }
) {}

const unavailable = () => new GrantBlocked({ reason: "store_unavailable" });

// A writer started without grants must still refuse if a store appears.
// Never treat a failed read of a configured store as an empty store.
export const checkGrant = (pool: string, account: string, drain?: Drain) =>
  Effect.gen(function* checkAttempts() {
    if (!drain?.grantPhases) {
      return yield* requireNoGrantStore.pipe(Effect.mapError(unavailable));
    }
    const attempts = yield* drain
      .grantPhases(pool)
      .pipe(Effect.mapError(unavailable));
    if (attempts.some(({ slot }) => slot === account)) {
      return yield* new GrantBlocked({ reason: "grant_open" });
    }
  });
