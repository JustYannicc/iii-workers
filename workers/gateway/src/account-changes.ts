// When an account was last turned on or off, removed, signed in or given a used limit back, per
// instance: until the accounts are read again, what was worked out from them is over.
import { Clock, Context, Effect, Layer } from "effect";

import { nudgeBalance } from "./balance-triggers.ts";

/** By instance, the time of the last change. After a restart the next reading is soon enough. */
export class AccountChanges extends Context.Service<
  AccountChanges,
  Map<string, number>
>()("gateway/AccountChanges") {
  static readonly layer = Layer.sync(
    AccountChanges,
    () => new Map<string, number>()
  );
}

const record = (instance: string) =>
  Effect.gen(function* recordChange() {
    (yield* AccountChanges).set(instance, yield* Clock.currentTimeMillis);
  });

/** An account changed: the forecast waits for the next reading, and the shares are worked out anew. */
export const accountChanged = (instance: string) =>
  record(instance).pipe(
    Effect.andThen(nudgeBalance(instance, "account-change"))
  );

/** An account may have changed, or is seen to have: only the forecast waits. */
export const accountMayHaveChanged = record;
