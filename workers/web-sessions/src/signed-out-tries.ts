// A site can say for a while that an account is signed out though it is not. Where its description
// says so (`signed_out_may_pass`), the hourly job opens the saved session again a few times over the
// next hours and looks. It types nothing and presses nothing. A yes connects the account again;
// anything else leaves its state and reason as they were, and the last one is announced, since
// whoever tells the person may wait for it (looks-again.ts). A sign-in kept as not confirmed is not
// this module's: such an account says not_confirmed (unconfirmed-functions.ts).
import { Clock, Effect, Option } from "effect";
import { EvlogLogger, saidOnce, sayingChanges } from "iii-effect";

import { routeOf, siteOf } from "./account-of.ts";
import type { Site, Why } from "./contracts.ts";
import { isMoreToCome, whileLooking } from "./looks-again.ts";
import {
  allMissed,
  dropMissed,
  HOUR_MS,
  isDue,
  isPast,
  oneMore,
  readMissed,
  sinceCheck,
  swapMissed,
} from "./missed.ts";
import type { Missed } from "./missed.ts";
import { checkOwn } from "./own-session.ts";
import {
  accountKey,
  announce,
  listAccounts,
  publicState,
  stillCurrent,
} from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";

/** Answers that leave the next try something to find out. After any other the person is needed. */
const MAY_PASS: ReadonlySet<Why> = new Set<Why>([
  "check_refused",
  "sign_in_unavailable",
  "signed_out",
]);

/**
 * The pause before the next try, `count` made: each twice the last, all of them the hours set, and
 * none under an hour, since the job runs once in that time.
 */
const pauseAfter = (count: number, s: Settings) =>
  Math.max(
    HOUR_MS,
    (s.signed_out_tries_hours * HOUR_MS * 2 ** count) /
      (2 ** s.signed_out_tries - 1)
  );

const isTryDue = (
  rec: Account,
  before: Missed | undefined,
  s: Settings,
  nowMs: number
) => {
  if (!isMoreToCome(before, s)) {
    return false;
  }
  if (before !== undefined) {
    return isDue(before, pauseAfter(before.count, s), nowMs);
  }
  // None made yet: counted from when the site said it.
  const pause = pauseAfter(0, s);
  const saidMs = Date.parse(rec.checked_at ?? "");
  return isPast(saidMs + pause, pause, nowMs);
};

/**
 * Counts a try before it is made, so one cut off by a restart is not made over and over, and two
 * jobs at once make one. Not once a sign-in began, or the account changed in any other way.
 */
const take = (rec: Account, s: Settings) =>
  Effect.gen(function* taking() {
    if (!(yield* stillCurrent(rec))) {
      return;
    }
    const kept = yield* readMissed(rec.site, rec.account);
    const before = sinceCheck(kept.missed, rec);
    const nowMs = yield* Clock.currentTimeMillis;
    if (!isTryDue(rec, before, s, nowMs)) {
      return;
    }
    const pause = pauseAfter((before?.count ?? 0) + 1, s);
    const next = oneMore(rec, before, nowMs, pause);
    return (yield* swapMissed(kept, next)) ? { before, next } : undefined;
  }).pipe(withSessionLock(rec.site, rec.account));

/** Whether the account's route is available: no visit is made without it, and none counted. */
const isRouted = (site: Site, rec: Account, s: Settings) =>
  routeOf(site, rec.account, s).pipe(
    sayingChanges(`the route of ${rec.site}/${rec.account}`),
    Effect.as(true),
    Effect.catchTag("RouteUnavailable", () => Effect.succeed(false))
  );

/** Says that no look is left. Not of an account that changed meanwhile, which was announced as such. */
const sayOver = (rec: Account) =>
  Effect.gen(function* over() {
    if (yield* stillCurrent(rec)) {
      yield* announce(publicState(rec));
    }
  }).pipe(withSessionLock(rec.site, rec.account));

const tryOne = (rec: Account, s: Settings) =>
  Effect.gen(function* one() {
    // A site no worker has described since is nobody's to visit.
    const site = Option.getOrUndefined(
      yield* siteOf(rec.site).pipe(Effect.option)
    );
    if (
      site?.signed_out_may_pass !== true ||
      !(yield* isRouted(site, rec, s))
    ) {
      return "none" as const;
    }
    const looked = yield* whileLooking(
      rec,
      Effect.gen(function* look() {
        const taken = yield* take(rec, s);
        return taken === undefined
          ? undefined
          : { ...taken, own: yield* Effect.result(checkOwn(site, rec)) };
      })
    );
    if (looked === undefined) {
      return "none" as const;
    }
    const { before, next } = looked;
    const isLast = !isMoreToCome(next, s);
    const why = yield* Effect.fromResult(looked.own).pipe(
      Effect.map((own) => (own.works ? undefined : own.why)),
      // Swallowed on purpose: the account already needs its person, and the try is counted.
      Effect.catchTag("NeedsPerson", (failure) => Effect.succeed(failure.why)),
      // The route went down after it was asked: nothing reached the site, so nothing was tried.
      Effect.tapErrorTag("RouteUnavailable", () =>
        before === undefined
          ? dropMissed(rec.site, rec.account)
          : swapMissed({ raw: next }, before)
      ),
      // The last one got no answer, and no other follows. One not made is made again.
      Effect.tapError(({ _tag }) =>
        isLast && _tag !== "RouteUnavailable" ? sayOver(rec) : Effect.void
      )
    );
    if (why === undefined) {
      return "back" as const;
    }
    const isPersonNeeded = !MAY_PASS.has(why);
    if (isPersonNeeded) {
      yield* swapMissed({ raw: next }, { ...next, over: true });
    }
    if (isLast || isPersonNeeded) {
      yield* sayOver(rec);
    }
    return "tried" as const;
  });

/** The hourly job's tries of every account a site may have called signed out wrongly. */
export const sweepSignedOut = Effect.gen(function* sweep() {
  const s = yield* settings.get;
  if (s.signed_out_tries === 0) {
    return;
  }
  const nowMs = yield* Clock.currentTimeMillis;
  const missed = yield* allMissed;
  const count = { back: 0, failed: 0, tried: 0 };
  for (const rec of yield* listAccounts()) {
    if (rec.state !== "needs_person" || rec.why !== "signed_out") {
      continue;
    }
    const kept = missed.get(accountKey(rec.site, rec.account));
    const before = sinceCheck(kept, rec);
    if (!isTryDue(rec, before, s, nowMs)) {
      continue;
    }
    // Said once per change for each account: the job goes on with the others.
    const did = yield* tryOne(rec, s).pipe(
      saidOnce(`trying the signed-out ${rec.site}/${rec.account} again`, {
        say: "kind",
      }),
      Effect.map(Option.getOrElse(() => "failed" as const))
    );
    if (did !== "none") {
      count[did] += 1;
    }
  }
  if (count.back + count.failed + count.tried > 0) {
    (yield* EvlogLogger).set({ web: { signed_out: count } });
  }
});
