// Which of iii's chats T3 Code has written in. From then on, what such a chat asks for counts as
// asked for from T3 Code, for good, also when a person goes on in it or moves it to another agent:
// nobody can tell whose idea the next step is. Kept here and not in the chat's metadata, which any
// worker can replace.
import { Effect, Option, Schema } from "effect";
import { call, implement } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import { isCopy } from "../chat/ids.ts";
import { isOnRecord } from "../chat/record.ts";
import { chatAbout } from "../chat/stock.ts";
import { chatOrigin } from "../contracts.ts";

const SCOPE = "t3-code-origins";
const FROM_T3 = "t3-code";

/**
 * Marks a chat of another agent's before a call of the door writes into it. The chats of T3 Code's
 * own threads need none: this worker has each on record before it writes there (`chat/ours.ts`).
 * Fails when it cannot be written down.
 */
export const markFromT3 = (sessionId: string) =>
  call(stateSet, { key: sessionId, scope: SCOPE, value: FROM_T3 });

/** Any mark counts, also one this version cannot read. */
const isMarked = (sessionId: string) =>
  Effect.gen(function* looking() {
    if (isCopy(sessionId) || (yield* isOnRecord(sessionId))) {
      return true;
    }
    const kept = yield* call(stateGet, { key: sessionId, scope: SCOPE });
    return (kept ?? null) !== null;
  });

/** What iii notes in a chat's metadata when another chat's agent, or a person there, made it. */
const Made = Schema.Struct({
  parent_session_id: Schema.optional(Schema.NullOr(Schema.String)),
  side_chat_of: Schema.optional(Schema.NullOr(Schema.String)),
});
const readMade = Schema.decodeUnknownOption(Made);

/** The chats this one came out of; undefined when that cannot be told. */
const parentsOf = (sessionId: string) =>
  call(chatAbout, { session_id: sessionId }).pipe(
    Effect.map((about) => {
      const made =
        about === null
          ? Option.none()
          : readMade(about.meta.metadata ?? {}).pipe(
              Option.map(({ parent_session_id: parent, side_chat_of: main }) =>
                [parent, main, about.meta.forked_from].flatMap((id) =>
                  (id ?? "") === "" ? [] : [id ?? ""]
                )
              )
            );
      return Option.getOrUndefined(made);
    })
  );

/** More chats than any one comes out of. */
const MOST = 50;

/** Whether this chat, or one it came out of, is marked. What cannot be told counts as marked. */
const isFromT3 = (sessionId: string) =>
  Effect.gen(function* climbing() {
    const seen = new Set([sessionId]);
    // A set hands out what is added while it is gone through.
    for (const id of seen) {
      if (seen.size > MOST || (yield* isMarked(id))) {
        return true;
      }
      const parents = yield* parentsOf(id);
      if (parents === undefined) {
        return true;
      }
      for (const parent of parents) {
        seen.add(parent);
      }
    }
    return false;
  });

export const originLive = implement(chatOrigin, ({ session_id: sessionId }) =>
  isFromT3(sessionId).pipe(Effect.map((from_t3) => ({ from_t3 })))
);
