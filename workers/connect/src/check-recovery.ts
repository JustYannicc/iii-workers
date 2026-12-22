// Run only the checks Connect missed. No grant sweep, deliveries, web sessions or
// forced checks. A single consumer handles both the timer and the store answering.
import { Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { implement, raise } from "iii-effect";

import type { Wake } from "./check-retry.ts";
import { retryChecks } from "./check.ts";
import { checksFinished } from "./contracts.ts";
import { TokenStore } from "./token-store.ts";

export const checksFinishedLive = implement(checksFinished, () =>
  Effect.succeed({})
);

const retryRound = (wake: Wake) =>
  Effect.gen(function* checkMissed() {
    const { checked, needs_sign_in, unreachable } = yield* retryChecks(wake);
    if (checked.length + needs_sign_in.length + unreachable.length > 0) {
      yield* raise(checksFinished, {});
    }
  }).pipe(
    Effect.catchCause(() =>
      Effect.logWarning("Could not finish the account retries")
    ),
    withLogger("connect.retry-checks")
  );

export const retryMissedChecks = Effect.gen(function* retryMissedChecks() {
  const store = yield* TokenStore;
  yield* retryRound("start");
  return yield* store.resumed.pipe(
    Effect.timeoutOption("1 minute"),
    Effect.flatMap((answer) =>
      retryRound(Option.isSome(answer) ? "store" : "timer")
    ),
    Effect.forever
  );
});
