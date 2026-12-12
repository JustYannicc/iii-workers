// New messages, found by asking Beeper Desktop through connect every few seconds for what arrived
// since the last look, and handed to the messages hub one at a time, which raises
// messages::on-message for each. Connect carries requests, not sockets, so edits and deletions are
// not seen as they happen; messages::list shows them.
//
// It follows the events rule of workers/watching/README.md. What a look took, where it got to and
// how often each event was raised live in iii's state (followed.ts), so a restart neither repeats
// nor loses them. A look takes what is new into the record by compare-and-set, counting one more
// attempt for every event waiting, then hands each to the hub through the engine, oldest first,
// and records by a second compare-and-set which the engine took. An event the engine refused gets
// its attempt back and is raised again at the next look; one that may have landed (a timeout, a
// lost answer) keeps it, and after raiseAttempts it is given up and reported as gave_up. Events
// are recorded once and delivered at least once: an observer deduplicates on event_id.
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
  Struct,
} from "effect";
import { call, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { stateGet, stateSwap } from "iii-effect/state";
import { deliver } from "messages/backend";
import type { NotRaised, Refused } from "messages/backend";

import { given } from "./beeper.ts";
import * as c from "./contracts.ts";
import {
  accept,
  counted,
  Followed,
  giveUp,
  narrowed,
  newsOf,
  settled,
  startingPoint,
  stretchOf,
  Waiting,
} from "./followed.ts";
import type { FollowedRecord, Found, WaitingEvent } from "./followed.ts";
import { networks, readStretch } from "./reading.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";

/** Where the record is kept: this worker's own state scope, one key. */
const SCOPE = "messages-beeper";
const KEY = "events";
/** Codes with which the engine says a call never reached anyone. */
const REFUSED_BY_ENGINE = new Set(["function_not_found", "FORBIDDEN"]);

type LookCode = typeof c.LookCode.Type;
type Stored = typeof Followed.Encoded;

/** The record as stored, decoded; `stored` without `record` is one this worker did not write. */
const readRecord = Effect.gen(function* reading() {
  const raw = yield* call(stateGet, { key: KEY, scope: SCOPE });
  if (raw === null || raw === undefined) {
    return { record: undefined, stored: undefined, unreadable: false };
  }
  const record = yield* Schema.decodeUnknownEffect(Followed)(raw).pipe(
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );
  return {
    record,
    stored:
      record === undefined ? undefined : Schema.encodeSync(Followed)(record),
    unreadable: record === undefined,
  };
});

/** Writes `next` if the record is still `stored`: the value written, or why it was not. */
const write = (stored: Stored | undefined, next: FollowedRecord) => {
  const value = Schema.encodeSync(Followed)(next);
  return call(stateSwap, {
    expected: stored,
    key: KEY,
    scope: SCOPE,
    value,
  }).pipe(
    Effect.map(({ swapped }) =>
      swapped
        ? { code: undefined, value }
        : { code: "record_conflict" as const, value: undefined }
    ),
    Effect.catch(() =>
      Effect.succeed({ code: "record_failed" as const, value: undefined })
    )
  );
};

/** Whether the engine took the event, surely did not, or may have. */
const outcomeOf = (failed: NotRaised | Refused | CallFailed) => {
  if (failed._tag === "NotRaised") {
    return failed.landed === "no" ? "refused" : "unknown";
  }
  if (failed._tag === "Refused") {
    return "refused";
  }
  return REFUSED_BY_ENGINE.has(failed.code) ? "refused" : "unknown";
};

/** Hands the hub one event through the engine, so an answer means the engine took it. */
const raise = (each: WaitingEvent) =>
  call(
    deliver,
    { event: { ...Struct.omit(each, ["attempts"]), kind: "new" } },
    { dispatch: "remote" }
  ).pipe(
    Effect.match({
      onFailure: outcomeOf,
      onSuccess: () => "took" as const,
    })
  );

/** Takes what is new in a read of the whole stretch, as far as there is room. */
const take = (
  record: FollowedRecord,
  read: readonly Found[],
  room: number,
  network: ReturnType<typeof networks>
) =>
  Effect.gen(function* taking() {
    const news = newsOf(record, read);
    const chosen = news.slice(0, Math.max(0, room));
    const taken = yield* Effect.all(
      chosen.map((each) =>
        network(each.chat).pipe(
          Effect.map((on) =>
            given(Waiting, { ...each, attempts: 0, network: on })
          )
        )
      )
    );
    return {
      full: chosen.length < news.length,
      record: accept(record, read, taken, chosen.length === news.length),
      taken: taken.length,
    };
  });

/**
 * One look, as a function of its own so each is one wide event: counts and codes, never what a
 * message said or whose it was. One look at a time in this process; copies of the worker are kept
 * apart by the compare-and-set.
 */
export const lookLive = (() => {
  const one = Semaphore.makeUnsafe(1);
  const network = networks();
  return implement(c.look, () =>
    Semaphore.withPermits(
      one,
      1
    )(
      Effect.gen(function* looking() {
        const { mostWaiting, raiseAttempts } = yield* settings.get;
        const codes: LookCode[] = [];
        let givenUp: readonly string[] = [];
        const ended = (fields: {
          readonly first: boolean;
          readonly new: number;
          readonly raised: number;
          readonly waiting: number;
        }) =>
          Effect.as(note({ ...fields, codes, given_up: givenUp.length }), {
            ...fields,
            codes,
            given_up: [...givenUp],
          });
        const nothing = { first: false, new: 0, raised: 0, waiting: 0 };

        const read = yield* Effect.option(readRecord);
        if (Option.isNone(read)) {
          codes.push("state_unavailable");
          return yield* ended(nothing);
        }
        const { record, stored, unreadable } = read.value;
        if (unreadable) {
          codes.push("record_unreadable");
          return yield* ended(nothing);
        }
        if (record === undefined) {
          const started = yield* write(
            undefined,
            startingPoint(yield* Clock.currentTimeMillis)
          );
          if (started.code !== undefined) {
            codes.push(started.code);
          }
          return yield* ended({ ...nothing, first: true });
        }

        // Give up what was raised often enough, then read as far as there is room.
        const kept = giveUp(record, raiseAttempts);
        givenUp = kept.given;
        if (givenUp.length > 0) {
          codes.push("gave_up");
          yield* Effect.logWarning(
            `${givenUp.length} new messages were given up after ${raiseAttempts} attempts`
          );
        }
        let next: FollowedRecord = kept.record;
        let taken = 0;
        const room = mostWaiting - next.waiting.length;
        if (room <= 0) {
          codes.push("full");
        } else {
          const found = yield* readStretch(stretchOf(next));
          const nearer = found.complete
            ? undefined
            : narrowed(next, found.found);
          if (nearer === undefined) {
            if (!found.complete) {
              codes.push("cut_short");
            }
            const took = yield* take(next, found.found, room, network);
            ({ record: next, taken } = took);
            if (took.full) {
              codes.push("full");
            }
          } else {
            next = nearer;
          }
        }

        // Count an attempt for everything waiting, and record it with what was taken.
        const raising = counted(next);
        let current = stored;
        if (
          JSON.stringify(Schema.encodeSync(Followed)(raising)) !==
          JSON.stringify(stored)
        ) {
          const reserved = yield* write(stored, raising);
          if (reserved.value === undefined) {
            codes.push(reserved.code);
            return yield* ended({ ...nothing, waiting: record.waiting.length });
          }
          current = reserved.value;
        }

        // Raise oldest first and stop at the first that does not land, so observers see them in order.
        const took = new Set<string>();
        const givenBack = new Set<string>();
        for (const each of raising.waiting) {
          if (codes.includes("not_raised")) {
            givenBack.add(each.event_id);
          } else {
            const outcome = yield* raise(each);
            if (outcome === "took") {
              took.add(each.event_id);
            } else {
              codes.push("not_raised");
              if (outcome === "refused") {
                givenBack.add(each.event_id);
              }
            }
          }
        }
        const after = settled(raising, took, givenBack);
        if (took.size > 0 || givenBack.size > 0) {
          const recorded = yield* write(current, after);
          if (recorded.code !== undefined) {
            codes.push(recorded.code);
          }
        }
        return yield* ended({
          first: false,
          new: taken,
          raised: took.size,
          waiting: after.waiting.length,
        });
      })
    )
  );
})();

/** While events are switched on, a look every `pollSeconds`; a failed one is tried at the next. */
export const events = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* polling() {
        const { events: on, pollSeconds } = yield* settings.get;
        if (on) {
          yield* call(c.look, {}).pipe(Effect.ignore);
        }
        yield* Effect.sleep(Duration.seconds(pollSeconds));
      })
    )
  )
);
