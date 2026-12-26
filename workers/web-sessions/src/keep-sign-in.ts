// A sign-in the person did and the site's check could not confirm, kept until it can be.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schedule } from "effect";

import { now } from "./account-of.ts";
import { storageKeys } from "./auth.ts";
import type { Site } from "./contracts.ts";
import { noteKept } from "./kept.ts";
import { needs } from "./marking.ts";
import { stillCurrent } from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { Sessions, StoreFailed } from "./store.ts";
import type { Saved } from "./store.ts";
import { checkedBy } from "./unconfirmed.ts";

/** The person's sign-in is only in the tab: a store that did not answer is asked once more. */
export const onceMore = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.retry({
      schedule: Schedule.spaced("1 second"),
      times: 1,
      while: (failure) =>
        failure instanceof StoreFailed && failure.code === undefined,
    })
  );

/** Keeps the sign-in beside the account's session, unless a newer start owns the account now. */
export const keepSignIn = (
  site: Site,
  rec: Account,
  session: Saved,
  finished: SignInFinished
) =>
  Effect.gen(function* keep() {
    if (!(yield* stillCurrent(rec))) {
      return;
    }
    const sessions = yield* Sessions;
    const stored = yield* sessions.read(site.id, rec.account);
    const at = yield* now;
    const kept = {
      checked_at: at,
      checked_by: checkedBy(site),
      id: randomUUID(),
      kept_at: at,
      origin: site.origins[0] ?? "",
      session,
    };
    yield* sessions.writeUnconfirmed(site.id, rec.account, kept, {
      fresh: Option.isNone(stored),
      keys: storageKeys(site),
      // A Reconnect of an account that works keeps its state until the new sign-in connects.
      ownWorks: rec.state === "connected",
    });
    // The account's own state is announced next, whatever it was before.
    yield* noteKept(rec, Option.some(kept), true);
    yield* needs(rec, "not_confirmed", undefined, undefined, finished);
  }).pipe(withSessionLock(site.id, rec.account));
