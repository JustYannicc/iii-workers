/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Visits to an account since its last finished check that decided nothing: checks of a connected one
// that could not finish, or the tries of one the site called signed out (signed-out-tries.ts). Kept
// beside the account's record, never in it: a missed check says nothing about the account, and a
// property the previous version does not know would break its compare-and-set (records.ts).
//
// Each record names the finished check it follows (`of`, that check's time). Another finished check,
// by any version of this worker, ends it at once, whether or not it is deleted.
import { Clock, Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";
import { stateGet, stateList, stateSwap, stateTake } from "iii-effect/state";

import type { CheckMissed } from "./account-contracts.ts";
import {
  accountKey,
  announce,
  findAccount,
  publicState,
  stillCurrent,
} from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { CurrentVisit } from "./visit.ts";
import type { Visit } from "./visit.ts";

const SCOPE = "web-sessions.missed";
export const HOUR_MS = 3_600_000;
/** The job that looks runs once an hour: without this, a try due seconds later waits an hour more. */
const EARLY_MS = HOUR_MS / 2;

const Missed = Schema.Struct({
  account: Schema.String,
  /** When the last of them was. */
  at: Schema.String,
  count: Schema.Int,
  next_at: Schema.String,
  of: Schema.optionalKey(Schema.String),
  /** The site asked for the person: no more tries by itself. */
  over: Schema.optionalKey(Schema.Literal(true)),
  /** When the first of them was. */
  since: Schema.String,
  site: Schema.String,
});
export type Missed = typeof Missed.Type;

const decode = Schema.decodeUnknownOption(Missed);
const iso = (ms: number) => new Date(ms).toISOString();

/** What is kept, while it follows the account's last finished check. */
export const sinceCheck = (missed: Missed | undefined, rec: Account) =>
  missed?.of === rec.checked_at ? missed : undefined;

/** All that is kept, by account, whether or not it still follows the account's last check. */
export const allMissed = call(stateList, { scope: SCOPE }).pipe(
  Effect.map(
    (values): ReadonlyMap<string, Missed> =>
      new Map(
        values
          .flatMap((value) => Option.toArray(decode(value)))
          .map((missed) => [accountKey(missed.site, missed.account), missed])
      )
  )
);

/** One account's, with the raw value a compare-and-set expects. */
export const readMissed = (site: string, account: string) =>
  call(stateGet, { key: accountKey(site, account), scope: SCOPE }).pipe(
    Effect.map((raw) => ({ missed: Option.getOrUndefined(decode(raw)), raw }))
  );

/** Writes it only over what was read: whether it did. */
export const swapMissed = (
  { raw }: Pick<Effect.Success<ReturnType<typeof readMissed>>, "raw">,
  next: Missed
) =>
  call(stateSwap, {
    expected: raw ?? undefined,
    key: accountKey(next.site, next.account),
    scope: SCOPE,
    value: next,
  }).pipe(Effect.map(({ swapped }) => swapped));

/** Forgets it, with the account or once it is over. Called under the account's lock. */
export const dropMissed = (site: string, account: string) =>
  call(stateTake, { key: accountKey(site, account), scope: SCOPE });

/** One more of them now, after `before`, the next one due in `pauseMs`. */
export const oneMore = (
  { account, checked_at: of, site }: Account,
  before: Missed | undefined,
  nowMs: number,
  pauseMs: number
): Missed => {
  const at = iso(nowMs);
  // Later than now: the clock was set back since.
  const earlier = before !== undefined && Date.parse(before.since) <= nowMs;
  const next = {
    account,
    at,
    count: (before?.count ?? 0) + 1,
    next_at: iso(nowMs + pauseMs),
    since: earlier ? before.since : at,
    site,
  };
  return of === undefined ? next : { ...next, of };
};

/** How long after the `count`th missed check in a row the next one is made. */
export const missedPause = (count: number, s: Settings) =>
  Math.min(
    s.missed_check_hours * 2 ** (count - 1),
    s.missed_check_most_hours,
    s.keep_alive_hours
  ) * HOUR_MS;

/**
 * Whether a pause of `pauseMs` that ends at `endMs` is over. One further away than it is long was
 * set by a clock since set back, or by a longer setting, and is over. So is one that cannot be read.
 */
export const isPast = (endMs: number, pauseMs: number, nowMs: number) => {
  const left = endMs - nowMs;
  return !(left > EARLY_MS) || left > pauseMs;
};

/** Whether the next visit is due, `pauseMs` being the pause given now after as many. */
export const isDue = (missed: Missed, pauseMs: number, nowMs: number) =>
  isPast(Date.parse(missed.next_at), pauseMs, nowMs);

/** What a list says of it: only of an account that counts as connected. */
export const shownMissed = (
  rec: Account,
  kept: Missed | undefined
): { readonly check_missed?: CheckMissed } => {
  const missed = rec.state === "connected" ? sinceCheck(kept, rec) : undefined;
  return missed === undefined ? {} : { check_missed: { since: missed.since } };
};

/** The account as others may see it, with the checks it misses. */
export const publicWithMissed = (rec: Account) =>
  readMissed(rec.site, rec.account).pipe(
    Effect.orDie,
    Effect.map(({ missed }) => ({
      ...publicState(rec),
      ...shownMissed(rec, missed),
    }))
  );

/**
 * Notes that a check of a connected account could not finish, one somebody asked for (`hand`) or one
 * of the hourly job's by when it began; the first in a row is announced. Only while the account is
 * as that check read it: one forgotten, checked or signed in meanwhile has nothing to note. Of two
 * checks at once one counts. A check somebody asked for never lengthens the pause: pressing it often
 * must not put off the next one made by itself.
 */
export const noteMissed = (rec: Account, begun: "hand" | number) =>
  rec.state === "connected"
    ? Effect.gen(function* note() {
        if (!(yield* stillCurrent(rec))) {
          return;
        }
        const kept = yield* readMissed(rec.site, rec.account);
        const nowMs = yield* Clock.currentTimeMillis;
        const before = sinceCheck(kept.missed, rec);
        if (before !== undefined) {
          const lastMs = Date.parse(before.at);
          if (begun === "hand" || (lastMs >= begun && lastMs <= nowMs)) {
            return;
          }
        }
        const pause = missedPause(
          (before?.count ?? 0) + 1,
          yield* settings.get
        );
        const next = oneMore(rec, before, nowMs, pause);
        const written = yield* swapMissed(kept, next);
        if (written && before === undefined) {
          yield* announce({ ...publicState(rec), ...shownMissed(rec, next) });
        }
      }).pipe(
        withSessionLock(rec.site, rec.account),
        // Said, not passed on: the check's own failure is what its caller hears.
        saidOnce(`noting a missed check of ${rec.site}/${rec.account}`, {
          say: "kind",
        }),
        Effect.asVoid
      )
    : Effect.void;

/**
 * Deletes what no longer follows the account's last finished check, or has no account; after a
 * `yes` that left the record as it was, whatever there is. Where a finished check left a connected
 * account connected, its record says nothing new: that it is over is announced.
 */
const settle = (
  site: string,
  account: string,
  after: "check" | "sweep" | "yes"
) =>
  Effect.gen(function* settling() {
    const { missed, raw } = yield* readMissed(site, account);
    if (raw === null || raw === undefined) {
      return;
    }
    const rec = Option.getOrUndefined(yield* findAccount(site, account));
    if (
      after !== "yes" &&
      rec !== undefined &&
      sinceCheck(missed, rec) !== undefined
    ) {
      return;
    }
    yield* dropMissed(site, account);
    if (after !== "sweep" && rec?.state === "connected") {
      yield* announce(publicState(rec));
    }
  }).pipe(
    withSessionLock(site, account),
    // What is left over says nothing and is looked at again by the next hourly job.
    saidOnce(`forgetting the missed checks of ${site}/${account}`, {
      say: "kind",
    }),
    Effect.asVoid
  );

/**
 * Whether a failed check is a missed one. Not when the account's route was not available, nor when it
 * came too soon after another request or check and opened no page. Once one is open, a turn that is
 * too far off cuts the check off, as every later one would be at the same pace.
 */
const isMissed = (failure: string, { opened }: Visit) =>
  failure === "TooFast" ? opened : failure !== "RouteUnavailable";

/**
 * Runs a check of the account and keeps count: one that finished, whatever it said, ends what was
 * missed. A page that asks for the person is such an answer. One that was not made counts for nothing.
 */
export const countingMisses =
  (rec: Account, by: "hand" | "itself") =>
  <A, E extends { readonly _tag: string }, R>(check: Effect.Effect<A, E, R>) =>
    Effect.gen(function* counted() {
      const startedMs = yield* Clock.currentTimeMillis;
      const visit: Visit = { opened: false };
      const said = yield* check.pipe(
        Effect.provideService(CurrentVisit, visit),
        Effect.tapError(({ _tag }) =>
          isMissed(_tag, visit)
            ? noteMissed(rec, by === "hand" ? by : startedMs)
            : Effect.void
        )
      );
      yield* settle(rec.site, rec.account, "check");
      return said;
    });

/** After a call's own renewal, whose check said yes and is not noted on the account. */
export const renewalWorked = ({ account, site }: Account) =>
  settle(site, account, "yes");

/** What a sign-in, a restart or another version of this worker left behind. */
export const sweepMissed = (accounts: readonly Account[]) =>
  Effect.gen(function* sweep() {
    const known = new Map(
      accounts.map((rec) => [accountKey(rec.site, rec.account), rec])
    );
    for (const [key, missed] of yield* allMissed) {
      const rec = known.get(key);
      if (rec === undefined || sinceCheck(missed, rec) === undefined) {
        yield* settle(missed.site, missed.account, "sweep");
      }
    }
  });
