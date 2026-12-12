// Following the person's memberships, the way plex follows plays: every poll_minutes the
// memberships are read once, compared with what was recorded, and each change is raised as
// patreon::on-membership. The record lives in iii's state, one key per account, so every copy of
// the worker shares it; it holds fingerprints and counters, never what Patreon said (changes.ts).
//
// Delivery is at least once, but for an event given up on, which is reported with its id. A look
// reserves its new events in the record by compare-and-set, then raises up to raises_per_look of
// the pending events one at a time: each try is claimed by compare-and-set just before its raise,
// and the next write records how it went. A crash, a raise that did not land, or a record that
// could not be written leaves the event pending, and the next look raises it again with the same
// event_id. Raising again is bounded by what the failure proves. A raise the engine refused before
// it reached anyone (function_not_found, FORBIDDEN) never landed: it stays due and is raised again
// at every look. Any other failed raise may have landed, and so may one that landed and could not
// be recorded: these count, in the event's entry of the record (attempts.ts), and once the count
// reaches raise_attempts the event is given up, taking it off the due list for good and reporting
// its id in given_up. When a look's changes would take the due list past max_due, the look is held:
// it records nothing new and reports due_full until what is due is taken. Every look that did not
// end with everything raised and recorded says why in `code`, on its output and wide event. When to
// look is poll.ts.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { claimOne, settleOne, withoutGivenUp } from "./attempts.ts";
import type { Raised } from "./attempts.ts";
import { eventOf, Followed, reserve, statusOf } from "./changes.ts";
import { checkMemberships, onMembership } from "./events.ts";
import type { CheckCode, MembershipEvent } from "./events.ts";
import { readIdentity } from "./identity.ts";
import { settings } from "./settings.ts";
import type { Membership } from "./shapes.ts";
import { accountUsed } from "./watching.ts";

/** Failures by which the engine refused a call before it reached the function: it never ran. */
const REFUSED = new Set(["function_not_found", "FORBIDDEN"]);

/**
 * What became of one raise: it answered, the engine refused it before it reached anyone, or it
 * may have run (a timeout, an interruption, an answer lost). Sent through the engine, never run
 * in this process, so an answer is the engine's: a local run would answer before its observers
 * were told.
 */
const raise = (event: MembershipEvent) =>
  call(onMembership, event, { dispatch: "remote" }).pipe(
    Effect.as("delivered" as const),
    Effect.catch(({ code, message }) =>
      Effect.as(
        Effect.logWarning(
          `patreon::on-membership was not raised (${code}): ${message}`
        ),
        REFUSED.has(code) ? ("refused" as const) : ("uncertain" as const)
      )
    )
  );

/** A value as JSON with its keys sorted, as state compares two values. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : inner
  );

/** Where the record is kept: iii's state, one key per account. */
const SCOPE = "patreon";
const keyOf = (account: string) => `followed/${account}`;

/** The record and the value it was read as, for the compare-and-set; none on a first look. */
const readFollowed = (account: string) =>
  Effect.gen(function* reading() {
    const stored: unknown = yield* call(stateGet, {
      key: keyOf(account),
      scope: SCOPE,
    });
    if (stored === null || stored === undefined) {
      return { record: undefined, stored: undefined, unreadable: false };
    }
    // A record that does not decode is left as it is: the look reports it, and raises nothing.
    const record = yield* Schema.decodeUnknownEffect(Followed)(stored).pipe(
      Effect.option,
      Effect.map(Option.getOrUndefined)
    );
    return { record, stored, unreadable: record === undefined };
  });

/**
 * Writes `next` if the record is still `stored`: its encoded value when written, "conflict" when
 * another copy wrote first, "failed" when state did not answer.
 */
const writeFollowed = (account: string, stored: unknown, next: Followed) => {
  const value = Schema.encodeSync(Followed)(next);
  return call(stateSwap, {
    ...(stored === undefined ? {} : { expected: stored }),
    key: keyOf(account),
    scope: SCOPE,
    value,
  }).pipe(
    Effect.map(({ swapped }): unknown => (swapped ? value : "conflict")),
    Effect.catch(() => Effect.succeed<unknown>("failed"))
  );
};

/** The code of a look that recorded what it raised: what still deserves saying, most first. */
const finalCode = (look: {
  readonly failedRaise: boolean;
  readonly first: boolean;
  readonly givenUp: number;
  readonly held: boolean;
  readonly moreDue: boolean;
  readonly skipped: number;
  readonly unknownStatus: boolean;
}): typeof CheckCode.Type | undefined => {
  if (look.held) {
    return "due_full";
  }
  if (look.failedRaise) {
    return "raise_failed";
  }
  if (look.moreDue) {
    return "more_due";
  }
  if (look.givenUp > 0) {
    return "gave_up";
  }
  if (look.first) {
    return "starting_point";
  }
  if (look.unknownStatus) {
    return "unknown_status";
  }
  return look.skipped > 0 ? "skipped" : undefined;
};

/**
 * A full due list holds the look: it records nothing new and leaves the record where it was, so
 * the first look after the list drains finds the net change since. A look when nothing is due goes
 * ahead, so one look's changes never hold the account for good.
 */
const holdWhenFull = (
  record: Followed | undefined,
  reserved: { readonly added: number; readonly next: Followed },
  maxDue: number
): { readonly held: boolean; readonly next: Followed } =>
  record !== undefined &&
  record.pending.length > 0 &&
  reserved.added > 0 &&
  reserved.next.pending.length > maxDue
    ? { held: true, next: record }
    : { held: false, next: reserved.next };

/**
 * Raises the first `most` due events of `next` one at a time. Each compare-and-set gives the raise
 * before it its outcome and claims the next event's try immediately before that raise; the first
 * also carries what `next` changed, and a last one records the last raise. A write that conflicts or
 * fails stops the run.
 */
const raiseInTurn = (look: {
  readonly account: string;
  readonly memberships: readonly Membership[];
  readonly most: number;
  readonly next: Followed;
  readonly stored: unknown;
}) =>
  Effect.gen(function* raising() {
    const toRaise = look.next.pending.slice(0, look.most);
    let record = look.next;
    let current = look.stored;
    let writes = 0;
    let delivered = 0;
    let failedRaise = false;
    let unknownStatus = false;
    let previous: { readonly id: string; readonly raised: Raised } | undefined;
    for (const target of [...toRaise, undefined]) {
      const settledRecord =
        previous === undefined
          ? record
          : settleOne(record, previous.id, previous.raised);
      const wanted =
        target === undefined
          ? settledRecord
          : claimOne(settledRecord, target.event_id);
      if (
        current === undefined ||
        canonical(Schema.encodeSync(Followed)(wanted)) !== canonical(current)
      ) {
        const written = yield* writeFollowed(look.account, current, wanted);
        if (written === "conflict" || written === "failed") {
          // A refused raise whose give-back this write carried keeps its claim: one high.
          return {
            delivered,
            failedRaise,
            moreDue: false,
            pending: record.pending.length,
            stopped: written,
            unknownStatus,
            writes,
          };
        }
        current = written;
        writes += 1;
      }
      record = wanted;
      if (target === undefined) {
        break;
      }
      const claimed = record.pending.find(
        ({ event_id }) => event_id === target.event_id
      );
      const membership = look.memberships.find(
        ({ id }) => id === target.membership_id
      );
      if (
        membership?.patron_status !== undefined &&
        membership.patron_status !== null &&
        statusOf(membership.patron_status) === null
      ) {
        unknownStatus = true;
      }
      const raised: Raised = yield* raise(
        eventOf(claimed ?? target, look.memberships)
      );
      if (raised === "delivered") {
        delivered += 1;
      } else {
        failedRaise = true;
      }
      previous = { id: target.event_id, raised };
    }
    return {
      delivered,
      failedRaise,
      moreDue: toRaise.length < look.next.pending.length,
      pending: record.pending.length,
      stopped: undefined,
      unknownStatus,
      writes,
    };
  });

/**
 * One follower per worker. A look reads the record, takes off it the events whose attempts are used
 * up, reserves its new events (advancing each counter it takes), and raises the raises_per_look
 * oldest due events one at a time, each try claimed by compare-and-set just before its raise
 * (raiseInTurn, attempts.ts).
 */
export const makeFollower = () => {
  // One look at a time in this process; copies of the worker are kept apart by the compare-and-set.
  const one = Semaphore.makeUnsafe(1);

  return implement(checkMemberships, () =>
    Semaphore.withPermits(
      one,
      1
    )(
      Effect.gen(function* check() {
        const log = yield* EvlogLogger;
        const settled = yield* settings.get;
        const named = settled.account === "" ? undefined : settled.account;
        // The account first, so the memberships read and the record compared are the same account's.
        const account = yield* accountUsed(named);
        const { listed, memberships, skipped } = yield* readIdentity(account);
        const ended = (
          code: typeof CheckCode.Type | undefined,
          fields: {
            readonly first: boolean;
            readonly raised: number;
            readonly given_up?: readonly string[];
            readonly pending?: number;
          }
        ) => {
          const givenUp = fields.given_up ?? [];
          log.set({
            memberships: {
              ...(code === undefined ? {} : { code }),
              first: fields.first,
              given_up: givenUp,
              pending: fields.pending ?? 0,
              raised: fields.raised,
              seen: memberships.length,
              skipped: skipped.length,
            },
          });
          return {
            ...(code === undefined ? {} : { code }),
            first: fields.first,
            ...(givenUp.length === 0 ? {} : { given_up: [...givenUp] }),
            memberships: memberships.length,
            raised: fields.raised,
            ...(skipped.length === 0 ? {} : { skipped: skipped.length }),
          };
        };

        // An answer without the memberships relationship says nothing about them: not zero, unread.
        if (!listed) {
          return ended("read_failed", { first: false, raised: 0 });
        }
        const read = yield* readFollowed(account).pipe(Effect.option);
        if (Option.isNone(read)) {
          return ended("read_failed", { first: false, raised: 0 });
        }
        const { record, stored, unreadable } = read.value;
        if (unreadable) {
          return ended("record_unreadable", { first: false, raised: 0 });
        }
        const first = record === undefined;
        const { base, givenUp } = withoutGivenUp(
          record,
          settled.raise_attempts
        );
        const { held, next } = holdWhenFull(
          base,
          reserve(base, memberships, {
            account,
            at: yield* Clock.currentTimeMillis,
            epoch: randomUUID().slice(0, 8),
            lapseDays: settled.lapse_days,
            skipped,
          }),
          settled.max_due
        );

        // Raise the due events in turn, each claimed immediately before its raise. The first write
        // also reserves this look's new events and takes the given-up ones off the list.
        const run = yield* raiseInTurn({
          account,
          memberships,
          most: settled.raises_per_look,
          next,
          stored,
        });
        const outcome = {
          first,
          // Nothing was written if the first write conflicted: the given-up events are still due.
          given_up:
            run.stopped === "conflict" && run.writes === 0 ? [] : givenUp,
          // A first write that conflicted left the record as it was read.
          pending:
            run.stopped === "conflict" && run.writes === 0
              ? (record?.pending.length ?? 0)
              : run.pending,
          raised: run.delivered,
        };
        if (run.stopped !== undefined) {
          return ended(
            run.stopped === "failed" ? "record_failed" : "record_conflict",
            outcome
          );
        }
        return ended(
          finalCode({
            failedRaise: run.failedRaise,
            first,
            givenUp: givenUp.length,
            held,
            moreDue: run.moreDue,
            skipped: skipped.length,
            unknownStatus: run.unknownStatus,
          }),
          outcome
        );
      })
    )
  );
};

export const onMembershipLive = implement(onMembership, (event) =>
  Effect.gen(function* raisedEvent() {
    const log = yield* EvlogLogger;
    log.set({ membership: { change: event.change, event_id: event.event_id } });
    return event;
  })
);
