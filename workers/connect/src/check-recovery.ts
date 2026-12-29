// Run only the checks Connect missed. No grant sweep, deliveries, web sessions or
// forced checks. A single consumer handles both the timer and the store answering.
import { Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { implement, raise } from "iii-effect";

import { askApisOf, askDueApis } from "./api-states.ts";
import type { Wake } from "./check-retry.ts";
import { checkFirst, retryChecks } from "./check.ts";
import { checksFinished } from "./contracts.ts";
import { tryMissedAgain } from "./declared-copies.ts";
import { followUses } from "./declared-in-use.ts";
import { nextFirstCheck } from "./first-checks.ts";
import { LastAnswers } from "./last-answers.ts";
import { TokenStore } from "./token-store.ts";

export const checksFinishedLive = implement(checksFinished, () =>
  Effect.succeed({})
);

const retryRound = (wake: Wake) =>
  Effect.gen(function* checkMissed() {
    const { checked, needs_sign_in, unreachable } = yield* retryChecks(wake);
    const switched = yield* askDueApis;
    if (
      switched ||
      checked.length + needs_sign_in.length + unreachable.length > 0
    ) {
      yield* raise(checksFinished, {});
    }
  }).pipe(
    Effect.catchCause(() =>
      Effect.logWarning("Could not finish the account retries")
    ),
    withLogger("connect.retry-checks")
  );

/** Apart from the checks and after them: it can wait for a worker, and holds up no word of theirs. */
const followRound = LastAnswers.use(({ reads }) => reads.follow).pipe(
  Effect.andThen(followUses),
  Effect.andThen(tryMissedAgain),
  Effect.catchCause(() =>
    Effect.logWarning(
      "Could not ask a worker again, or try a declared copy again"
    )
  ),
  withLogger("connect.follow-uses")
);

export const retryMissedChecks = Effect.gen(function* retryMissedChecks() {
  const store = yield* TokenStore;
  yield* retryRound("start");
  return yield* store.resumed.pipe(
    Effect.timeoutOption("1 minute"),
    Effect.flatMap((answer) =>
      retryRound(Option.isSome(answer) ? "store" : "timer")
    ),
    Effect.andThen(followRound),
    Effect.forever
  );
});

/** The most accounts just connected that are checked at once. */
const FIRST_CHECKS = 4;

/** Checks each account just connected as soon as it is, and tells the open page what came of it. */
export const checkAsConnected = nextFirstCheck.pipe(
  Effect.flatMap((named) =>
    Effect.all([checkFirst(named), askApisOf(named, "due")]).pipe(
      Effect.map((made) => made.includes(true)),
      Effect.tap((made) => (made ? raise(checksFinished, {}) : Effect.void)),
      Effect.catchCause(() =>
        Effect.logWarning("Could not finish an account's first check")
      ),
      withLogger("connect.first-check")
    )
  ),
  Effect.forever,
  Effect.replicateEffect(FIRST_CHECKS, {
    concurrency: "unbounded",
    discard: true,
  })
);
