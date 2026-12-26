import { Array as Rows, Effect, Result, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { InboxError } from "./contracts.ts";
import {
  askList,
  getPending,
  needsYouList,
  needYouItem,
} from "./stock-contracts.ts";
import type {
  AskEntry,
  NeedYouItem,
  PendingRecord,
} from "./stock-contracts.ts";
import type { Held } from "./store.ts";

export const read = <A>(effect: Effect.Effect<A, CallFailed, IIIWorker>) =>
  effect.pipe(Effect.mapError(() => new InboxError({ reason: "unavailable" })));

const readRow = Schema.decodeUnknownResult(needYouItem);

/** What waits on a person, and how many rows could not be read. */
export const waiting = read(call(needsYouList, {})).pipe(
  Effect.map(({ items }) => {
    const [sources, unreadable] = Rows.separate(
      items.map((row) => readRow(row))
    );
    return { sources, unreadable: unreadable.length };
  })
);

export const asksFor = (
  sessionId: string,
  state: "expired" | "open" = "open",
  cursor?: string
): Effect.Effect<readonly AskEntry[], InboxError, IIIWorker> =>
  read(
    call(
      askList,
      cursor === undefined
        ? { limit: 200, session_id: sessionId, state }
        : { cursor, limit: 200, session_id: sessionId, state }
    )
  ).pipe(
    Effect.flatMap((page) =>
      page.cursor === undefined
        ? Effect.succeed(page.entries)
        : asksFor(sessionId, state, page.cursor).pipe(
            Effect.map((rest) => [...page.entries, ...rest])
          )
    )
  );

export const isSpecialAsk = (entry: AskEntry) =>
  entry.deliver_to !== undefined ||
  entry.permission !== undefined ||
  entry.trust !== undefined ||
  entry.terminal !== undefined ||
  entry.relay !== undefined ||
  entry.withdraw !== undefined;

export const pendingFor = (
  source: NeedYouItem
): Effect.Effect<PendingRecord | undefined, InboxError, IIIWorker> => {
  const functionCallId = source.ref.function_call_id;
  if (functionCallId === undefined) {
    return Effect.succeed(undefined);
  }
  return read(
    call(getPending, {
      session_id: source.session_id,
      function_call_id: functionCallId,
    })
  ).pipe(Effect.map((result) => result?.pending));
};

/** What the gate holds under this request's call now; null for nothing. */
export const holdOf = ({
  functionCallId,
  sessionId,
}: Pick<Held, "functionCallId" | "sessionId">) =>
  read(
    call(
      getPending,
      { function_call_id: functionCallId, session_id: sessionId },
      { timeout: "10 seconds" }
    )
  );

/** Whether the gate still holds exactly this request, undecided. */
export const stillHeld = (held: Held) =>
  holdOf(held).pipe(
    Effect.map(
      (result) =>
        result !== null &&
        result.pending.approved !== true &&
        result.pending.session_id === held.sessionId &&
        result.pending.function_call_id === held.functionCallId &&
        result.pending.pending_at === held.raisedAt
    )
  );

/**
 * Whether this request is over for certain: the gate holds nothing under its call, or a request asked
 * at another time. "Approved" is not over: the gate takes that mark back when the call could not be
 * released, and then the same request waits again.
 */
export const isGone = (held: Held) =>
  holdOf(held).pipe(
    Effect.map(
      (result) => result === null || result.pending.pending_at !== held.raisedAt
    )
  );

export interface AskLookup {
  readonly entries: readonly AskEntry[];
  readonly failed: boolean;
}

export const asksForSessions = (
  sources: readonly NeedYouItem[]
): Effect.Effect<
  {
    readonly asks: ReadonlyMap<string, AskLookup>;
    readonly stockAvailable: boolean;
  },
  never,
  IIIWorker
> =>
  Effect.gen(function* loadSessionAsks() {
    const sessions = [
      ...new Set(
        sources.flatMap((source) =>
          source.kind === "question" ? [source.session_id] : []
        )
      ),
    ];
    const asks = new Map<string, AskLookup>();
    let stockAvailable = true;
    for (const sessionId of sessions) {
      const open = yield* Effect.result(asksFor(sessionId));
      const expired = yield* Effect.result(asksFor(sessionId, "expired"));
      const openEntries = Result.isSuccess(open)
        ? open.success.filter((entry) => entry.session_id === sessionId)
        : [];
      const expiredEntries = Result.isSuccess(expired)
        ? expired.success.filter((entry) => entry.session_id === sessionId)
        : [];
      const returnedWrongSession =
        (Result.isSuccess(open) &&
          open.success.length !== openEntries.length) ||
        (Result.isSuccess(expired) &&
          expired.success.length !== expiredEntries.length);
      const failed =
        !Result.isSuccess(open) ||
        !Result.isSuccess(expired) ||
        returnedWrongSession;
      if (failed) {
        stockAvailable = false;
      }
      asks.set(sessionId, {
        entries: [...openEntries, ...expiredEntries],
        failed,
      });
    }
    return { asks, stockAvailable };
  });
