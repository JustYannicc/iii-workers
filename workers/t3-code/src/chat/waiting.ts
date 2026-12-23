// What T3 waits for a person to answer, and iii has no card for: said in the chat, so that nothing
// waits unseen. T3's list names it for every thread, whatever kind it is, also a sub-agent's in a
// thread of its own. It is looked at again and again, so no single moment can be missed.
import { Effect, Option } from "effect";
import { sayingChanges } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { threadAbove } from "../t3/list.ts";
import type { T3List } from "../t3/list.ts";
import { isShownAsked } from "./asking.ts";
import { remark } from "./chat.ts";
import type { Chat, Work } from "./chat.ts";
import { entryOf } from "./ids.ts";
import { isOurs } from "./ours.ts";

/** How many are said in one look: T3 can name any number. */
const AT_ONCE = 20;

/** What waited at the last look, by T3's id of it, and whether that needs no more words. */
export type Waiting = ReadonlyMap<string, boolean>;

const say = (chat: Chat, requestId: string, isBelow: boolean): Work<boolean> =>
  Effect.gen(function* saying() {
    if (!isBelow && (yield* isShownAsked(chat, requestId))) {
      // The card may go before T3 has its answer.
      return false;
    }
    if (yield* isOurs(chat)) {
      yield* remark(
        chat,
        entryOf(requestId, "waits"),
        isBelow
          ? "A sub-agent waits for an answer. Look at its question in T3 Code."
          : "The agent waits for you. Look at what it asks in T3 Code."
      );
    }
    return true;
  });

/**
 * Says what waits now and waited at the look before already: a question just asked gets its card
 * first, and one just answered is gone from T3's list a moment later.
 */
export const sayWaiting = (
  list: T3List,
  chatOf: (threadId: string) => Chat | undefined,
  before: Waiting
): Effect.Effect<Waiting, never, IIIWorker> =>
  Effect.gen(function* looking() {
    const now = new Map<string, boolean>();
    let looked = 0;
    for (const { id, pendingRuntimeRequest } of list.threads.values()) {
      if (pendingRuntimeRequest === null) {
        continue;
      }
      const { id: requestId } = pendingRuntimeRequest;
      const was = before.get(requestId);
      now.set(requestId, was ?? false);
      const chat = chatOf(threadAbove(list, id));
      if (
        was !== false ||
        looked >= AT_ONCE ||
        chat?.shown === undefined ||
        chat.deleted
      ) {
        continue;
      }
      const said = yield* say(chat, requestId, chat.threadId !== id).pipe(
        sayingChanges("saying what T3 Code waits for"),
        // One chat that cannot be written must not keep the others from their word.
        Effect.option
      );
      const isSaid = Option.getOrElse(said, () => false);
      now.set(requestId, isSaid);
      looked += isSaid || Option.isNone(said) ? 1 : 0;
    }
    return now;
  });
