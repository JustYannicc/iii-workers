// The one move of sessions web-sessions kept under its own name into Connect's, run at every
// start until nothing is left: for each account, Connect's empty secret takes the session by
// compare-and-set, and web-sessions' copy is deleted only once Connect's holds one, or when
// Connect keeps no such account, so no copy is left behind for good. Stopping
// halfway loses nothing; running again finishes it. A visitor's session stays where it is.
import { Effect, Layer, Option, Redacted } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { GUEST } from "./account-of.ts";
import { webSession } from "./connect-contracts.ts";
import { movedInto } from "./connect-store.ts";
import { listAccounts } from "./records.ts";
import { compareAndSet } from "./registry.ts";
import { secretDelete, sessionName } from "./store.ts";

const valueAt = (ref: string) =>
  resolveSecret(ref).pipe(
    Effect.map((value) => Option.some(Redacted.value(value))),
    Effect.catchIf(
      (e) => e.code === "SECRET_NOT_FOUND",
      () => Effect.succeed(Option.none<string>())
    )
  );

/** Moves one account's session; says whether web-sessions' own copy is gone now. */
const moveOne = (site: string, account: string) =>
  Effect.gen(function* one() {
    const ours = yield* valueAt(`secret://${sessionName(site, account)}`);
    if (Option.isNone(ours)) {
      return false;
    }
    const asked = yield* call(webSession, { account, site }).pipe(
      Effect.map(Option.some),
      // An account Connect does not keep is no account: its session is not kept either.
      Effect.catchTag("AccountNotFound", () =>
        Effect.succeed(
          Option.none<{ consumers: readonly string[]; secret: string }>()
        )
      )
    );
    if (Option.isNone(asked)) {
      yield* call(secretDelete, { name: sessionName(site, account) });
      return true;
    }
    const place = asked.value;
    const theirs = yield* valueAt(place.secret);
    if (Option.isNone(theirs)) {
      return false;
    }
    const value = movedInto(theirs.value, ours.value);
    if (Option.isSome(value)) {
      const { swapped } = yield* call(compareAndSet, {
        consumers: place.consumers,
        expected: theirs.value,
        name: place.secret.replace(/^secret:\/\//iu, ""),
        value: value.value,
      });
      if (!swapped) {
        return false;
      }
    }
    // Connect's holds a session now (this one, or a newer one signed in since): ours goes.
    yield* call(secretDelete, { name: sessionName(site, account) });
    return true;
  });

/** At start, in the background: every account's session that is still web-sessions' own. */
export const movedToConnect: Layer.Layer<never, never, IIIWorker> =
  Layer.effectDiscard(
    Effect.gen(function* move() {
      const accounts = yield* listAccounts();
      let moved = 0;
      let left = 0;
      for (const a of accounts.filter((x) => x.account !== GUEST)) {
        const done = yield* moveOne(a.site, a.account).pipe(
          Effect.orElseSucceed(() => false)
        );
        if (done) {
          moved += 1;
        } else {
          left += 1;
        }
      }
      yield* Effect.logInfo(
        `sessions moved to Connect: ${moved}; not moved now: ${left}`
      );
    }).pipe(Effect.ignore, Effect.forkDetach, Effect.asVoid)
  );
