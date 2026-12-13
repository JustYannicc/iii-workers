// The scheduled look: every sign-in whose accounts were last read check_every_hours ago or more is
// read again (raising aws::on-accounts-changed for what changed), and the approvals an earlier
// version prepared are dropped, since nothing reads them. A sign-in that cannot be read is skipped, counted with its failure on the wide
// event; the next look tries again.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { KeyValueStore } from "effect/persistence";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { refresh } from "./accounts.ts";
import { PREFIX } from "./approvals.ts";
import { Checker } from "./check-contract.ts";
import { load } from "./choices.ts";
import { settings } from "./settings.ts";

const CHOICES = "choices/";

const look = Effect.gen(function* looking() {
  const log = yield* EvlogLogger;
  const kv = yield* KeyValueStore.KeyValueStore;
  const { check_every_hours: hours } = yield* settings.get;
  const due = Date.now() - hours * 3_600_000;
  const keys: readonly string[] = yield* kv.keys;
  const signIns = keys.flatMap((key) =>
    key.startsWith(CHOICES) ? [key.slice(CHOICES.length)] : []
  );
  let read = 0;
  // Why sign-ins were skipped, by failure; which sign-ins stays off the wide event.
  const skipped: string[] = [];
  for (const signIn of signIns) {
    const outcome = yield* Effect.result(
      load(signIn).pipe(
        Effect.flatMap((saved) =>
          saved.refreshed_at !== undefined &&
          Date.parse(saved.refreshed_at) > due
            ? Effect.succeed(false)
            : refresh(signIn).pipe(Effect.as(true))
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
