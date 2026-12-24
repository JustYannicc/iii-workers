// New messages, found by a /sync long-poll from the homeserver's token where the last look got to,
// and handed to the messages hub one at a time, which raises messages::on-message for each. Edits
// and redactions are not passed on: messages::list shows them. The invitations into the bridges'
// rooms are accepted on the way (joining.ts), since a chat can only be read once they are.
//
// It follows the events rule of workers/watching/README.md. What a look took, the token it got to
// and how often each event was raised live in iii's state (record.ts), so a restart neither
// repeats nor loses them. A look takes what is new into the record and raises at most
// raisesPerLook waiting events, oldest first, each try claimed by compare-and-set immediately
// before its raise (raising.ts). An event the engine refused gets its try back; one that may have
// landed keeps it, and after raiseAttempts it is given up and reported as gave_up. Events are
// recorded once and delivered at least once: an observer deduplicates on event_id.
import { Clock, Effect, Option, Semaphore } from "effect";
import { implement, saidOnce } from "iii-effect";

import * as c from "./contracts.ts";
import { acceptAtStart, acceptEvery, pollAccepting } from "./joining.ts";
import { lookFilter, takeBatch } from "./look-batch.ts";
import { sync } from "./matrix.ts";
import { raiseInTurn, readRecord } from "./raising.ts";
import { giveUp, startingPoint } from "./record.ts";
import type { FollowedRecord } from "./record.ts";
import { mergeRetry } from "./retry.ts";
import { loadRooms, roomsNoted } from "./rooms-noted.ts";
import { settings } from "./settings.ts";
import { keptLoginsByNetwork, note } from "./shared.ts";
import { drawMissingLines } from "./sign-in-state.ts";

type LookCode = typeof c.LookCode.Type;

/** What did not answer: the homeserver's failures are the messages model's, iii's state has others. */
const notAnswering = ({ _tag }: { readonly _tag: string }): LookCode =>
  _tag === "BackendUnavailable" || _tag === "Refused"
    ? "homeserver_unavailable"
    : "state_unavailable";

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
  // The long poll and held requests can wait independently. Only one at a time
  // can advance the record and claim deliveries in this process.
  const writing = Semaphore.makeUnsafe(1).withPermits(1);
  return implement(c.look, ({ only }) =>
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

      if (only === "invitations") {
        yield* acceptEvery.pipe(
          // Swallowed on purpose: the look's code says what did not answer, on its wide event.
          Effect.catch((error) =>
            Effect.sync(() => {
              codes.push(notAnswering(error));
            })
          )
        );
        return yield* ended(nothing);
      }
      const read = yield* loadRooms.pipe(
        Effect.andThen(readRecord),
        // Swallowed on purpose: a record that cannot be read ends the look as state_unavailable, on its wide event.
        Effect.option
      );
      if (Option.isNone(read)) {
        codes.push("state_unavailable");
        return yield* ended(nothing);
      }
      if (read.value.found !== "record") {
        if (only === "held") {
          return yield* ended(nothing);
        }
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
        // This answer holds every invitation that waits, and the token kept is past them.
        // Swallowed on purpose: rooms that cannot be noted end the look as state_unavailable.
        const joined = yield* acceptAtStart(now.value).pipe(Effect.option);
        if (Option.isNone(joined)) {
          codes.push("state_unavailable");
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
      const initial = read.value.current;
      const before = giveUp(initial.record, raiseAttempts).record;
      const room = mostWaiting - before.waiting.length;
      // Draw legacy sign-in lines before polling. Membership is checked again afterwards.
      // Swallowed on purpose: accounts_unread reports the failed read and preserves all tokens.
      const logins = yield* keptLoginsByNetwork.pipe(Effect.option);
      const lineOf = Option.isSome(logins)
        ? yield* linesFor(logins.value.since, undrawn)
        : undefined;
      const canRead = room > 0 && lineOf !== undefined;
      let unread: LookCode = "homeserver_unavailable";
      const main =
        canRead && only !== "held"
          ? yield* pollAccepting(
              before,
              before.waiting.length > 0 ? 0 : syncSeconds
            ).pipe(
              Effect.tapError((failure) =>
                Effect.sync(() => {
                  unread = notAnswering(failure);
                })
              ),
              // Swallowed on purpose: the look's code reports a failed poll and the queue still drains.
              Effect.option
            )
          : Option.none();
      // A slow retry, including its bridge lookup, never owns the writer.
      const retry =
        canRead && only === "held"
          ? yield* takeBatch(before, room, undefined, true, lineOf)
          : undefined;
      return yield* writing(
        Effect.gen(function* recording() {
          // A retry can finish while the main poll waits, or vice versa.
          // Swallowed on purpose: state_unavailable ends this look before any write or delivery.
          const fresh = yield* readRecord.pipe(Effect.option);
          if (Option.isNone(fresh)) {
            codes.push("state_unavailable");
            return yield* ended(nothing);
          }
          if (fresh.value.found !== "record") {
            codes.push("record_conflict");
            return yield* ended(nothing);
          }
          const { current } = fresh.value;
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
          let late: readonly string[] = [];
          const space = mostWaiting - next.waiting.length;
          if (room <= 0 || space <= 0) {
            codes.push("full");
          } else if (lineOf === undefined) {
            codes.push("accounts_unread");
          } else if (retry !== undefined) {
            codes.push(...retry.codes);
            const merged = mergeRetry(before, next, retry, space);
            if (merged === undefined) {
              codes.push("record_conflict");
              return yield* ended(nothing);
            }
            next = merged;
            ({ older, taken } = retry);
          } else if (Option.isNone(main)) {
            codes.push(unread);
          } else if (next.since === before.since) {
            const took = yield* takeBatch(
              next,
              space,
              main.value,
              only !== "main",
              lineOf
            );
            codes.push(...took.codes);
            ({ late, next, older, taken } = took);
          } else {
            codes.push("record_conflict");
            return yield* ended(nothing);
          }

          // Raise in turn; the first write also records what was taken and given up.
          const run = yield* raiseInTurn({
            current,
            most: raisesPerLook,
            next,
          });
          if (run.notRaised) {
            codes.push("not_raised");
          }
          if (run.stopped !== undefined) {
            codes.push(run.stopped);
          }
          // What new chats joined late had is in the record now, so they are asked for no more.
          if (run.stopped === undefined || run.writes > 0) {
            const rooms = yield* roomsNoted;
            for (const id of late) {
              rooms.late.delete(id);
            }
          }
          // A first write that lost its compare recorded nothing: what was given up is still waiting.
          const unwritten =
            run.stopped === "record_conflict" && run.writes === 0;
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
    })
  );
})();
