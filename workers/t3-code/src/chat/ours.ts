// Which chats this worker may write into. T3 says what a thread is called, and every agent in T3 can
// name a thread as it likes, so the name of a thread alone opens no chat in iii.
import { Effect } from "effect";
import { call } from "iii-effect";

import type { Chat, Work } from "./chat.ts";
import { AGENT, isCopy, threadOf } from "./ids.ts";
import { fateOf } from "./record.ts";
import { chatAbout } from "./stock.ts";

/**
 * Whether the chat is one of this worker's: iii runs it with T3 Code as its agent, and it is a copy
 * or was begun in iii with this worker, which wrote that down before T3 heard of it. While iii has
 * given this worker a turn there, it is.
 */
export const isOurs = (chat: Chat): Work<boolean> =>
  Effect.gen(function* asking() {
    const { isOld, sessionId, shown, threadId, turn } = chat;
    // Not after iii was away: the turn may have ended, and the chat be another agent's now.
    if (turn !== undefined && shown !== undefined && !isOld) {
      return true;
    }
    if (threadOf(sessionId) !== threadId) {
      // Named like the copy of another thread.
      return false;
    }
    const about = yield* call(chatAbout, { session_id: sessionId });
    if (about !== null) {
      const { harness, metadata } = about.meta;
      // As iii reads it: a chat without the one runs with the other, else with iii's own agent.
      if ((harness ?? metadata?.agent) !== AGENT) {
        return false;
      }
    }
    return isCopy(sessionId) || (yield* fateOf(sessionId)) !== undefined;
  });
