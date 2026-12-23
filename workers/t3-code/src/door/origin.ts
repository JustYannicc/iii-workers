// Which of iii's chats T3 Code has written in. From then on, what such a chat asks for counts as
// asked for from T3 Code, for good, also when a person goes on in it or moves it to another agent:
// nobody can tell whose idea the next step is. Kept here and not in the chat's metadata, which any
// worker can replace.
import { Effect, Option, Schema } from "effect";
import { call, implement } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import { isCopy } from "../chat/ids.ts";
import { fateOf } from "../chat/record.ts";
import { chatOrigin } from "../contracts.ts";

const SCOPE = "t3-code-origins";
const FROM_T3 = "t3-code";

const readOrigin = Schema.decodeUnknownOption(Schema.Literal(FROM_T3));

/**
 * Marks a chat of another agent's before a call of the door writes into it. The chats of T3 Code's
 * own threads need none: this worker has each on record before it writes there (`chat/ours.ts`).
 * Fails when it cannot be written down.
 */
export const markFromT3 = (sessionId: string) =>
  call(stateSet, { key: sessionId, scope: SCOPE, value: FROM_T3 });

export const originLive = implement(chatOrigin, ({ session_id: sessionId }) =>
  Effect.gen(function* originHandler() {
    if (isCopy(sessionId) || (yield* fateOf(sessionId)) !== undefined) {
      return { from_t3: true };
    }
    const kept = yield* call(stateGet, { key: sessionId, scope: SCOPE });
    return { from_t3: Option.isSome(readOrigin(kept)) };
  })
);
