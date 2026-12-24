// The scheduled look: every sign-in connect has whose accounts were last read check_every_hours
// ago or more is read again (raising aws::on-accounts-changed for what changed), and the approvals
// an earlier version prepared are dropped, since nothing reads them. A sign-in that cannot be read
// is skipped, counted with its failure on the wide event; the next look tries again. And, once
// when the worker starts, what an earlier version saved under the sign-ins' names is taken over.
import { listAccounts as listSignIns } from "connect/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { KeyValueStore } from "effect/persistence";
import * as Schedule from "effect/Schedule";
import { call, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { refresh } from "./accounts.ts";
import { PREFIX } from "./approvals.ts";
import { Checker } from "./check-contract.ts";
import { load } from "./choices.ts";
import { signInOf, takeOverFor } from "./send.ts";
import { settings } from "./settings.ts";

/** The sign-ins connect has now, by the names they have now. */
const signInNames = call(listSignIns, { service: "aws" }).pipe(
  Effect.map(({ accounts }) => accounts.map((each) => each.account))
);

const look = Effect.gen(function* looking() {
  const log = yield* EvlogLogger;
  const kv = yield* KeyValueStore.KeyValueStore;
  const { check_every_hours: hours } = yield* settings.get;
  const due = Date.now() - hours * 3_600_000;
  const keys: readonly string[] = yield* kv.keys;
  let read = 0;
  // Why sign-ins were skipped, by failure; which sign-ins stays off the wide event.
  const skipped: string[] = [];
  const signIns = yield* Effect.result(signInNames);
  if (signIns._tag === "Failure") {
    skipped.push(signIns.failure._tag);
  }
  for (const name of signIns._tag === "Success" ? signIns.success : []) {
    // One never listed waits for its first use: there is nothing to compare it with.
    const outcome = yield* Effect.result(
      signInOf(name).pipe(
        Effect.flatMap(load),
        Effect.flatMap(({ refreshed_at: at }) =>
          at === undefined || Date.parse(at) > due
            ? Effect.succeed(false)
            : refresh(name).pipe(Effect.as(true))
        )
      )
    );
    if (outcome._tag === "Failure") {
      skipped.push(outcome.failure._tag);
    } else if (outcome.success) {
      read += 1;
    }
  }
  const stale = keys.filter((key) => key.startsWith(PREFIX));
  for (const key of stale) {
    yield* kv.remove(key);
  }
  log.set({
    aws: {
      approvals_dropped: stale.length,
      read,
      skipped: skipped.length,
      skipped_for: skipped,
    },
  });
});

/**
 * Right after the worker starts, take over what an earlier version saved for every sign-in
 * connect has: a rename before that loses it. Connect or state may be starting too, so it is
 * tried again for a minute; after that, a call or the scheduled look does it.
 */
export const takenOverAtStart = Layer.effectDiscard(
  signInNames.pipe(
    // Every sign-in is tried, whatever another one's outcome.
    Effect.flatMap((names) =>
      Effect.validate(names, takeOverFor, { discard: true })
    ),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
    Effect.catch(() =>
      Effect.logWarning(
        "what an earlier version saved for the sign-ins was not all taken over at start; a call or the scheduled check does it"
      )
    ),
    Effect.forkScoped
  )
);

/** The check, on the settings, iii's state and the connection the worker gives it. */
export const checkerLive = Layer.effect(
  Checker,
  Effect.gen(function* checker() {
    const context = yield* Effect.context<
      | KeyValueStore.KeyValueStore
      | IIIWorker
      | Layer.Success<typeof settings.layer>
    >();
    return {
      check: look.pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Effect.logWarning("the scheduled look failed", cause)
        )
      ),
    };
  })
);
