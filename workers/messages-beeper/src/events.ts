// New messages, found by asking Beeper Desktop through connect every few seconds for what arrived
// since the last look, and handed to the messages hub one at a time, which raises
// messages::on-message for each. Connect carries requests, not sockets, so edits and deletions are
// not seen as they happen; messages::list shows them.
//
// It follows the events rule of workers/watching/README.md. What a look took, where it got to and
// how often each event was raised live in iii's state (followed.ts), so a restart neither repeats
// nor loses them. A look takes what is new into the record and raises at most raisesPerLook
// waiting events, oldest first, each try claimed by compare-and-set immediately before its raise
// (raising.ts). An event the engine refused gets its try back and is raised again at the next
// look; one that may have landed (a timeout, a lost answer, a look stopped in its middle) keeps it,
// and after raiseAttempts it is given up and reported as gave_up. A failed raise holds back no other
// event, so the order observers see is not promised. Events are recorded once and delivered at
// least once: an observer deduplicates on event_id.
import { Clock, Duration, Effect, Layer, Option } from "effect";
import { call, implement } from "iii-effect";

import { given } from "./beeper.ts";
import * as c from "./contracts.ts";
import {
  accept,
  giveUp,
  narrowed,
  newsOf,
  startingPoint,
  stretchOf,
  Waiting,
} from "./followed.ts";
import type { FollowedRecord, Found } from "./followed.ts";
import { lastFailure, reportLook } from "./look-failures.ts";
import type { LookFailure } from "./look-failures.ts";
import { raiseInTurn, readRecord } from "./raising.ts";
import { networks, readStretch } from "./reading.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";

type LookCode = typeof c.LookCode.Type;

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
 * message said or whose it was. Looks that overlap, in this process or in copies of the worker, are
 * kept apart by the compare-and-set: the one whose write loses stops.
 */
export const lookLive = (() => {
  const network = networks();
  return implement(c.look, () =>
    Effect.gen(function* looking() {
      const { mostWaiting, raiseAttempts, raisesPerLook } = yield* settings.get;
      const codes: LookCode[] = [];
      const ended = (fields: {
        readonly first: boolean;
        readonly given_up: readonly string[];
        readonly more_waiting: number;
        readonly new: number;
        readonly raised: number;
        readonly waiting: number;
      }) =>
        Effect.as(
          note({
            ...fields,
            codes,
            given_up: fields.given_up.length,
          }),
          {
            codes,
            first: fields.first,
            given_up: [...fields.given_up],
            new: fields.new,
            raised: fields.raised,
            waiting: fields.waiting,
          }
        );
      const nothing = {
        first: false,
        given_up: [],
        more_waiting: 0,
        new: 0,
        raised: 0,
        waiting: 0,
      };

      const read = yield* Effect.option(readRecord);
      if (Option.isNone(read)) {
        codes.push("state_unavailable");
        return yield* ended(nothing);
      }
      if (read.value.found !== "record") {
        // Nothing yet, or nothing this worker can read: what is in Beeper now is the starting point.
        if (read.value.found === "unreadable") {
          codes.push("record_unreadable");
          yield* Effect.logWarning(
            "The record of new messages could not be read; looking again from now, and what waited in it is not passed on"
          );
        }
        const started = yield* read.value.restart(
          startingPoint(yield* Clock.currentTimeMillis)
        );
        if (started.code !== undefined) {
          codes.push(started.code);
        }
        return yield* ended({ ...nothing, first: true });
      }
      const { current } = read.value;

      // Give up what was raised often enough, then read as far as there is room.
      const kept = giveUp(current.record, raiseAttempts);
      if (kept.given.length > 0) {
        codes.push("gave_up");
        yield* Effect.logWarning(
          `${kept.given.length} new messages were given up after ${raiseAttempts} attempts`
        );
      }
      let next: FollowedRecord = kept.record;
      let taken = 0;
      const room = mostWaiting - next.waiting.length;
      if (room <= 0) {
        codes.push("full");
      } else {
        const found = yield* readStretch(stretchOf(next));
        const nearer = found.complete ? undefined : narrowed(next, found.found);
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

      // Raise in turn; the first write also records what was taken and given up.
      const run = yield* raiseInTurn({ current, most: raisesPerLook, next });
      if (run.notRaised) {
        codes.push("not_raised");
      }
      if (run.stopped !== undefined) {
        codes.push(run.stopped);
      }
      // A first write that lost its compare recorded nothing: what was given up is still waiting.
      // One that failed may have landed, so its given-up ids are reported: twice, never not at all.
      const unwritten = run.stopped === "record_conflict" && run.writes === 0;
      return yield* ended({
        first: false,
        given_up: unwritten ? [] : kept.given,
        more_waiting: run.left,
        new: unwritten ? 0 : taken,
        raised: run.took,
        waiting: run.waiting,
      });
    })
  );
})();

/**
 * While events are switched on, a look every `pollSeconds`. A failed one is tried at the next, and
 * reported once each time what it fails with changes (`reportLook`), never swallowed.
 */
export const events = Layer.effectDiscard(
  Effect.gen(function* timer() {
    const last = yield* lastFailure();
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* polling() {
          const { events: on, pollSeconds } = yield* settings.get;
          if (on) {
            const failure = yield* call(c.look, {}).pipe(
              Effect.match({
                onFailure: (failed): LookFailure | undefined => failed,
                onSuccess: (): LookFailure | undefined => undefined,
              })
            );
            yield* reportLook(last, failure);
          }
          yield* Effect.sleep(Duration.seconds(pollSeconds));
        })
      )
    );
  })
);
