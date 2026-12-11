// Following the person's memberships, the way plex follows plays: every poll_minutes the
// memberships are read once, compared with what was recorded, and each change is raised as
// patreon::on-membership. The record lives in iii's state, one key per account, so every copy of
// the worker shares it; it holds fingerprints and counters, never what Patreon said (changes.ts).
//
// Delivery is at least once. A look reserves its new events in the record by compare-and-set,
// raises every pending event, then records which reached the engine by a second compare-and-set.
// A crash, a raise that did not land, or a record that could not be written leaves the event
// pending, and the next look raises it again with the same event_id. That is bounded: a copy
// raises one event raise_attempts times at most, then reports it as gave_up. Every look that did
// not end with everything raised and recorded says why in `code`, on its output and wide event.
import { randomUUID } from "node:crypto";

import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schedule,
  Schema,
  Semaphore,
} from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { eventOf, Followed, reserve } from "./changes.ts";
import { checkMemberships, onMembership, onPost } from "./events.ts";
import type { CheckCode, MembershipEvent } from "./events.ts";
import { readIdentity } from "./identity.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { accountUsed } from "./watching.ts";

/** Whether the event reached the engine. */
const raise = (event: MembershipEvent) =>
  call(onMembership, event).pipe(
    Effect.as(true),
    Effect.catch(({ message }) =>
      Effect.as(
        Effect.logWarning(`patreon::on-membership was not raised: ${message}`),
        false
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

/** Forgets the counts of events no longer pending: cleared by this copy or another. */
const forgetCleared = (attempts: Map<string, number>, next: Followed) => {
  const stillPending = new Set(next.pending.map(({ event_id }) => event_id));
  for (const id of attempts.keys()) {
    if (!stillPending.has(id)) {
      attempts.delete(id);
    }
  }
};

/**
 * One follower per worker. A look reads the record, reserves its new events in it by
 * compare-and-set (advancing each counter it takes), raises every event pending, then clears the
 * ones that reached the engine by a second compare-and-set. `attempts` counts, per event_id, the
 * looks of this copy that raised it; at raise_attempts it is raised no more and reported.
 */
export const makeFollower = () => {
  // One look at a time in this process; copies of the worker are kept apart by the compare-and-set.
  const one = Semaphore.makeUnsafe(1);
  const attempts = new Map<string, number>();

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
        const { memberships, skipped } = yield* readIdentity(account);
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

        const read = yield* readFollowed(account).pipe(Effect.option);
        if (Option.isNone(read)) {
          return ended("read_failed", { first: false, raised: 0 });
        }
        const { record, stored, unreadable } = read.value;
        if (unreadable) {
          return ended("record_unreadable", { first: false, raised: 0 });
        }
        const first = record === undefined;
        const { next } = reserve(record, memberships, {
          account,
          at: yield* Clock.currentTimeMillis,
          epoch: randomUUID().slice(0, 8),
          lapseDays: settled.lapse_days,
          skipped,
        });

        // Reserve: write the record when this look changed it, before raising anything.
        let current: unknown = stored;
        const changed =
          stored === undefined ||
          canonical(Schema.encodeSync(Followed)(next)) !== canonical(stored);
        if (changed) {
          const reserved = yield* writeFollowed(account, stored, next);
          if (reserved === "failed" || reserved === "conflict") {
            return ended(
              reserved === "failed" ? "record_failed" : "record_conflict",
              { first, raised: 0 }
            );
          }
          current = reserved;
        }

        // Raise every pending event, but those this copy raised raise_attempts times already.
        forgetCleared(attempts, next);
        const givenUp = next.pending
          .map(({ event_id }) => event_id)
          .filter((id) => (attempts.get(id) ?? 0) >= settled.raise_attempts);
        const toRaise = next.pending.filter(
          ({ event_id }) => !givenUp.includes(event_id)
        );
        const delivered: string[] = [];
        for (const pending of toRaise) {
          attempts.set(
            pending.event_id,
            (attempts.get(pending.event_id) ?? 0) + 1
          );
          if (yield* raise(eventOf(pending, memberships))) {
            delivered.push(pending.event_id);
          }
        }
        const failedRaise = delivered.length < toRaise.length;
        const outcome = {
          first,
          given_up: givenUp,
          pending: next.pending.length - delivered.length,
          raised: delivered.length,
        };

        // Record: clear what reached the engine.
        if (delivered.length > 0) {
          const cleared = yield* writeFollowed(account, current, {
            ...next,
            pending: next.pending.filter(
              ({ event_id }) => !delivered.includes(event_id)
            ),
          });
          if (cleared === "failed" || cleared === "conflict") {
            return ended(
              cleared === "failed" ? "record_failed" : "record_conflict",
              outcome
            );
          }
          for (const id of delivered) {
            attempts.delete(id);
          }
        }
        if (failedRaise) {
          return ended("raise_failed", outcome);
        }
        if (givenUp.length > 0) {
          return ended("gave_up", outcome);
        }
        return ended(skipped.length > 0 ? "skipped" : undefined, outcome);
      })
    )
  );
};

/**
 * Looks every poll_minutes for as long as the worker runs. It waits for the stored settings, then
 * ticks every minute and looks when poll_minutes have passed since the last look, so a change of
 * poll_minutes, or a 0 that turns it off, takes effect within a minute. Without a connected
 * Patreon account it does not look.
 */
export const polling = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.gen(function* poll() {
      let last = Number.NEGATIVE_INFINITY;
      yield* Effect.gen(function* tick() {
        const { account, poll_minutes } = yield* settings.get;
        const now = yield* Clock.currentTimeMillis;
        const due =
          (yield* settings.loaded) &&
          poll_minutes > 0 &&
          now - last >= poll_minutes * 60_000;
        if (due) {
          // Any failure, a defect included (connect not knowing the service yet), is no account.
          const connected = yield* service
            .find(account === "" ? undefined : account)
            .pipe(Effect.exit);
          if (Exit.isSuccess(connected)) {
            last = now;
            yield* call(checkMemberships, {}).pipe(
              Effect.catch(({ message }) =>
                Effect.logWarning(
                  `the Patreon memberships could not be checked: ${message}`
                )
              )
            );
          }
        }
        yield* Effect.sleep(Duration.minutes(1));
      }).pipe(
        // Whatever goes wrong in one tick is logged; the poll goes on.
        Effect.catchCause((cause) =>
          Effect.andThen(
            Effect.logWarning(
              `a look at the Patreon memberships broke: ${Cause.pretty(cause)}`
            ),
            Effect.sleep(Duration.minutes(1))
          )
        ),
        Effect.repeat(Schedule.forever)
      );
    })
  )
);

export const onMembershipLive = implement(onMembership, (event) =>
  Effect.gen(function* raisedEvent() {
    const log = yield* EvlogLogger;
    log.set({ membership: { change: event.change, event_id: event.event_id } });
    return event;
  })
);

// Served for observers. patreon::posts::check, which raises it, refuses: Patreon gives a patron no posts.
export const onPostLive = implement(onPost, (event) =>
  Effect.gen(function* raisedEvent() {
    const log = yield* EvlogLogger;
    log.set({
      post: { campaign: event.campaign.id, event_id: event.event_id },
    });
    return event;
  })
);
