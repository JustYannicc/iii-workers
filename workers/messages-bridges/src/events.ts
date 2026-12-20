// New messages, found by a /sync long-poll from the homeserver's token where the last look got to,
// and handed to the messages hub one at a time, which raises messages::on-message for each. Edits
// and redactions are not passed on: messages::list shows them.
//
// It follows the events rule of workers/watching/README.md. What a look took, the token it got to
// and how often each event was raised live in iii's state (record.ts), so a restart neither
// repeats nor loses them. A look takes what is new into the record and raises at most
// raisesPerLook waiting events, oldest first, each try claimed by compare-and-set immediately
// before its raise (raising.ts). An event the engine refused gets its try back; one that may have
// landed keeps it, and after raiseAttempts it is given up and reported as gave_up. Events are
// recorded once and delivered at least once: an observer deduplicates on event_id.
import { Clock, Duration, Effect, Layer, Option } from "effect";
import { call, implement, saidOnce } from "iii-effect";

import * as c from "./contracts.ts";
import { lookFilter, takeBatch } from "./look-batch.ts";
import { sync } from "./matrix.ts";
import { raiseInTurn, readRecord } from "./raising.ts";
import { giveUp, startingPoint } from "./record.ts";
import type { FollowedRecord } from "./record.ts";
import { settings } from "./settings.ts";
import { keptLoginsByNetwork, note } from "./shared.ts";
import { drawMissingLines } from "./sign-in-state.ts";

type LookCode = typeof c.LookCode.Type;

/**
 * Each account's line for this look, by account id: when it was kept, a stored time. An account
 * kept before keep times were recorded gets its line now, taken before the sync so a message
 * arriving while it waits is raised, and written into its record so it holds from then on. Until
 * the write goes through, that time is kept in `undrawn` and used again by the next look.
 */
const linesFor = (
  since: ReadonlyMap<string, number | undefined>,
  undrawn: Map<string, number>
) =>
  Effect.gen(function* drawing() {
    const before = yield* Clock.currentTimeMillis;
    for (const [account, at] of since) {
      if (at === undefined) {
        undrawn.set(account, undrawn.get(account) ?? before);
      } else {
        undrawn.delete(account);
      }
    }
    // This pass's lines, before a written one leaves `undrawn`: `since` was read before the write.
    const drawnNow = new Map(undrawn);
    if (undrawn.size > 0) {
      const drawn = yield* drawMissingLines(
        (account) => undrawn.get(account) ?? before
      ).pipe(saidOnce("messages-bridges sign-in line", { say: "kind" }));
      for (const account of Option.getOrElse(drawn, () => new Set<string>())) {
        undrawn.delete(account);
      }
    }
    return (account: string) => since.get(account) ?? drawnNow.get(account);
  });

/**
 * One look, as a function of its own so each is one wide event: counts and codes, never what a
 * message said or whose it was. Looks that overlap are kept apart by the compare-and-set.
 */
export const lookLive = (() => {
  /**
   * The line drawn for each account kept before keep times were recorded, by account id, while
   * its write into the record has not gone through: tried again on the next look with this time.
   */
  const undrawn = new Map<string, number>();
  return implement(c.look, () =>
    Effect.gen(function* looking() {
      const { mostWaiting, raiseAttempts, raisesPerLook, syncSeconds } =
        yield* settings.get;
      const codes: LookCode[] = [];
      const ended = (fields: {
        readonly first: boolean;
        readonly given_up: readonly string[];
        readonly new: number;
        readonly older: number;
        readonly raised: number;
        readonly waiting: number;
      }) =>
        Effect.as(
          note({ ...fields, codes, given_up: fields.given_up.length }),
          {
            ...fields,
            codes,
            given_up: [...fields.given_up],
          }
        );
      const nothing = {
        first: false,
        given_up: [],
        new: 0,
        older: 0,
        raised: 0,
        waiting: 0,
      };

      // Swallowed on purpose: a record that cannot be read ends the look as state_unavailable, on its wide event.
      const read = yield* Effect.option(readRecord);
      if (Option.isNone(read)) {
        codes.push("state_unavailable");
        return yield* ended(nothing);
      }
      if (read.value.found !== "record") {
        // Nothing yet, or nothing this worker can read: where the homeserver is now is the start.
        if (read.value.found === "unreadable") {
          codes.push("record_unreadable");
          yield* Effect.logWarning(
            "The record of new messages could not be read; looking again from now, and what waited in it is not passed on"
          );
        }
        const now = yield* sync({
          filter: lookFilter(0),
          seconds: 0,
          since: undefined,
        }).pipe(Effect.option);
        if (Option.isNone(now)) {
          codes.push("homeserver_unavailable");
          return yield* ended(nothing);
        }
        const started = yield* read.value.restart(
          startingPoint(now.value.next_batch)
        );
        if (started.code !== undefined) {
          codes.push(started.code);
        }
        return yield* ended({ ...nothing, first: true });
      }
      const { current } = read.value;

      // Give up what was raised often enough, then sync as far as there is room.
      const kept = giveUp(current.record, raiseAttempts);
      if (kept.given.length > 0) {
        codes.push("gave_up");
        yield* Effect.logWarning(
          `${kept.given.length} new messages were given up after ${raiseAttempts} attempts`
        );
      }
      let next: FollowedRecord = kept.record;
      let taken = 0;
      let older = 0;
      const room = mostWaiting - next.waiting.length;
      // Draw legacy sign-in lines before polling. Membership is checked again afterwards.
      // Swallowed on purpose: accounts_unread reports the failed read and the look keeps every cursor.
      const logins = yield* keptLoginsByNetwork.pipe(Effect.option);
      if (room <= 0) {
        codes.push("full");
      } else if (Option.isNone(logins)) {
        codes.push("accounts_unread");
      } else {
        const lineOf = yield* linesFor(logins.value.since, undrawn);
        const took = yield* takeBatch(next, room, syncSeconds, lineOf);
        codes.push(...took.codes);
        ({ next, older, taken } = took);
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
      const unwritten = run.stopped === "record_conflict" && run.writes === 0;
      return yield* ended({
        first: false,
        given_up: unwritten ? [] : kept.given,
        new: unwritten ? 0 : taken,
        older: unwritten ? 0 : older,
        raised: run.took,
        waiting: run.waiting,
      });
    })
  );
})();

/** Whether a look ended with nothing to wait for: the next one may start at once. */
const clean = (looked: Option.Option<typeof c.look.output.Type>) =>
  Option.isSome(looked) &&
  looked.value.codes.every((code) => code === "logins_unread");

/**
 * While events are switched on, one look after another. A clean look usually waited at the
 * homeserver already (its long-poll, `syncSeconds`), but one may answer at once (something
 * waiting, or a homeserver that does not hold the poll), so the next look starts no sooner than
 * `lookGapSeconds` after this one started; after any other look, the worker waits `retrySeconds`.
 * A failed look is said once each time what it fails with changes (`saidOnce`), never swallowed.
 */
export const events = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* following() {
        const {
          events: on,
          lookGapSeconds,
          retrySeconds,
        } = yield* settings.get;
        const started = yield* Clock.currentTimeMillis;
        const looked = on
          ? yield* call(c.look, {}).pipe(saidOnce("messages-bridges look"))
          : Option.none();
        if (!clean(looked)) {
          yield* Effect.sleep(Duration.seconds(retrySeconds));
          return;
        }
        const took = (yield* Clock.currentTimeMillis) - started;
        const rest = lookGapSeconds * 1000 - took;
        if (rest > 0) {
          yield* Effect.sleep(Duration.millis(rest));
        }
      })
    )
  )
);
