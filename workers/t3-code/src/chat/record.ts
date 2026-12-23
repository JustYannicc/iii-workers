// What this worker must still know after a restart: which chats it made and which a person deleted.
// A deleted chat never comes back, whatever T3 still says about its thread.
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

const SCOPE = "t3-code-chats";

/** `away`: this worker took its copy out of the list itself, and makes it again when it is needed. */
const fate = Schema.Literals(["away", "deleted", "shown"]);
export type Fate = typeof fate.Type;

const readFate = Schema.decodeUnknownOption(fate);

/** What became of this chat; none for one this worker never made. */
export const fateOf = (sessionId: string) =>
  call(stateGet, { key: sessionId, scope: SCOPE }).pipe(Effect.map(readFate));

export const keepFate = (sessionId: string, value: Fate) =>
  call(stateSet, { key: sessionId, scope: SCOPE, value });
