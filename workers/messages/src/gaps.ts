// What arrived while the history was away. A delivery the store cannot take still raises its
// event; the hub records a gap for its chat in iii's state instead: the earliest time it must read
// again from, and the ids of messages deleted meanwhile, ids only. One gap per chat, merged to the
// earliest time; at most historyGaps chats and historyGapDeletions deletions each, past which the
// delivery fails as not raised and its backend hands it over again. Once the store is back, the
// backfill reads each gap's window again from its backend and clears it (backfill.ts).
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateList, stateSwap } from "iii-effect/state";

import { settings } from "./settings.ts";

/** The state scope that holds one gap per chat, by the chat's id. */
export const GAPS = "messages.history-gaps";

const GapRecord = Schema.Struct({
  /** The chat, in the hub's ids. */
  chat: Schema.String,
  /** The backend's cursor the reading again got to, newest first; none to start from the newest. */
  cursor: Schema.optionalKey(Schema.String),
  /** Messages deleted while the store was away, by the network's id. */
  deleted: Schema.Array(Schema.String),
  /** Read again from the newest message back to this time, epoch milliseconds. */
  from_ms: Schema.Int,
  /**
   * How many deliveries were merged into it; none for the first alone. It sets a gap apart from
   * the one a backfill read before the last of them, so that one's settling does not clear it.
   */
  merged: Schema.optionalKey(Schema.Int),
});
export type Gap = typeof GapRecord.Type;

const decodeGap = Schema.decodeUnknownOption(GapRecord);

/** A gap that was not kept: the delivery fails as not raised, and its backend hands it over again. */
export class GapNotKept extends Schema.TaggedError<GapNotKept>()("GapNotKept", {
  reason: Schema.String,
}) {}

/** Compare-and-set races one record of a gap tolerates before it gives up. */
const RACES = 20;

/** Every gap waiting. A gap is stored as it decodes, so it is what a compare-and-set expects. */
export const gapsWaiting = call(stateList, { scope: GAPS }).pipe(
  Effect.map((values) =>
    values.flatMap((value) =>
      Option.match(decodeGap(value), {
        onNone: (): Gap[] => [],
        onSome: (gap) => [gap],
      })
    )
  )
);

const merged = (
  before: Gap,
  fromMs: number,
  deleted: string | undefined
): Gap => {
  const kept = new Set(before.deleted);
  if (deleted !== undefined) {
    kept.add(deleted);
  }
  // A cursor is dropped: what arrived now is newer than where the reading again had got to.
  return {
    chat: before.chat,
    deleted: [...kept],
    from_ms: Math.min(before.from_ms, fromMs),
    merged: (before.merged ?? 0) + 1,
  };
};

/**
 * Records that `chat` must be read again from `fromMs`, and `deleted` taken out of the store.
 * Fails as `GapNotKept` when state cannot take it or a bound is reached.
 */
export const recordGap = (
  chat: string,
  fromMs: number,
  deleted: string | undefined
) =>
  Effect.gen(function* recording() {
    const { historyGapDeletions, historyGaps } = yield* settings.get;
    for (let race = 0; race < RACES; race += 1) {
      const before = decodeGap(
        yield* call(stateGet, { key: chat, scope: GAPS })
      );
      let next: Gap;
      if (Option.isSome(before)) {
        next = merged(before.value, fromMs, deleted);
      } else {
        const waiting = yield* gapsWaiting;
        if (waiting.length >= historyGaps) {
          return yield* new GapNotKept({
            reason: `${historyGaps} chats already wait for their history to be read again (historyGaps)`,
          });
        }
        next = {
          chat,
          deleted: deleted === undefined ? [] : [deleted],
          from_ms: fromMs,
        };
      }
      if (next.deleted.length > historyGapDeletions) {
        return yield* new GapNotKept({
          reason: `the chat already has ${historyGapDeletions} deletions waiting (historyGapDeletions)`,
        });
      }
      const asked = { key: chat, scope: GAPS, value: next };
      const swap = yield* Option.isSome(before)
        ? call(stateSwap, { ...asked, expected: before.value })
        : call(stateSwap, asked);
      if (swap.swapped) {
        return next;
      }
    }
    return yield* new GapNotKept({
      reason: `it lost ${RACES} races with other deliveries`,
    });
  }).pipe(
    Effect.catchTag("CallFailed", (failed) =>
      Effect.fail(
        new GapNotKept({ reason: `state refused it (${failed.code})` })
      )
    )
  );

/**
 * Settles a gap read again: `to` where the reading got (none when done, which clears it). Only
 * from what was read: a gap a delivery changed meanwhile stays for the next run. Answers whether
 * it moved.
 */
export const settleGap = (gap: Gap, to: Gap | undefined) =>
  call(stateSwap, {
    expected: gap,
    key: gap.chat,
    scope: GAPS,
    value: to ?? null,
  }).pipe(Effect.map(({ swapped }) => swapped));
