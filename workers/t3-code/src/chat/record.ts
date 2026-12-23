// What this worker must still know after a restart: which chats it made and which a person deleted.
// A deleted chat never comes back, whatever T3 still says about its thread.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import type { Stop } from "./chat.ts";

const SCOPE = "t3-code-chats";

/**
 * `away`: this worker took its copy out of the list itself, and makes it again when it is needed.
 * `begun`: a person began it in iii, and T3 may not have its thread yet.
 * `kept`: a person has made the copy their own, so it is never taken out.
 */
const fate = Schema.Literals(["away", "begun", "deleted", "kept", "shown"]);
export type Fate = typeof fate.Type;

const readFate = Schema.decodeUnknownOption(fate);

/** Whether a chat of this fate stands in iii's list, unless a person deleted it. */
export const isThere = (now: Fate | undefined) =>
  now === "begun" || now === "kept" || now === "shown";

/** What became of this chat; undefined for one this worker never made. */
export const fateOf = (sessionId: string) =>
  call(stateGet, { key: sessionId, scope: SCOPE }).pipe(
    Effect.map((kept) => Option.getOrUndefined(readFate(kept)))
  );

export const keepFate = (sessionId: string, value: Fate) =>
  call(stateSet, { key: sessionId, scope: SCOPE, value });

/** How much was written into a chat in all, in characters: more than stands there. */
const WRITTEN = "t3-code-written";
const readWritten = Schema.decodeUnknownOption(Schema.Finite);

export const keepWritten = (sessionId: string, written: number) =>
  call(stateSet, { key: sessionId, scope: WRITTEN, value: written });

export const writtenInto = (sessionId: string) =>
  call(stateGet, { key: sessionId, scope: WRITTEN }).pipe(
    Effect.map((kept) => Option.getOrElse(readWritten(kept), () => 0))
  );

/** The cards this worker opened: when, for the last day, and the bytes of those iii keeps, by chat. */
const Cards = Schema.Struct({
  bytes: Schema.Record(Schema.String, Schema.Finite),
  opened: Schema.Array(Schema.Finite),
});
const CARDS = { key: "cards", scope: "t3-code-cards" };
const readCards = Schema.decodeUnknownOption(Cards);

export const keepCards = (value: typeof Cards.Type) =>
  call(stateSet, { ...CARDS, value });

export const keptCards = call(stateGet, CARDS).pipe(
  Effect.map((kept) =>
    Option.getOrElse(readCards(kept), (): typeof Cards.Type => ({
      bytes: {},
      opened: [],
    }))
  )
);

/** The thread whose agent began the one of this chat, when the line goes back to iii (`line.ts`). */
const LINE = "t3-code-began-by";
const readThreadId = Schema.decodeUnknownOption(Schema.String);

export const keepBeganBy = (sessionId: string, threadId: string) =>
  call(stateSet, { key: sessionId, scope: LINE, value: threadId });

export const beganBy = (sessionId: string) =>
  call(stateGet, { key: sessionId, scope: LINE }).pipe(
    Effect.map((kept) => Option.getOrUndefined(readThreadId(kept)))
  );

/** A Stop T3 does not have yet, so that a restart does not lose it. */
const STOPS = "t3-code-stops";

const Kept = Schema.Struct({
  at: Schema.Finite,
  entryId: Schema.optional(Schema.String),
  isBlind: Schema.Boolean,
  left: Schema.Array(Schema.String),
  runs: Schema.Array(Schema.String),
  turnId: Schema.String,
});
const readStop = Schema.decodeUnknownOption(Kept);

export const keepStop = (
  sessionId: string,
  { at, entryId, isBlind, left, runs, turnId }: Stop
) =>
  call(stateSet, {
    key: sessionId,
    scope: STOPS,
    value: {
      at,
      isBlind,
      left: [...left],
      runs: [...runs],
      turnId,
      ...(entryId === undefined ? undefined : { entryId }),
    },
  });

export const stopOf = (sessionId: string) =>
  call(stateGet, { key: sessionId, scope: STOPS }).pipe(
    Effect.map((kept): Stop | undefined => {
      const stop = Option.getOrUndefined(readStop(kept));
      return stop === undefined
        ? undefined
        : {
            ...stop,
            left: new Set(stop.left),
            runs: new Set(stop.runs),
            settled: new Set(),
          };
    })
  );

export const dropStop = (sessionId: string) =>
  call(stateTake, { key: sessionId, scope: STOPS });
