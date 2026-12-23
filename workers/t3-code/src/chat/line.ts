// Threads that other threads began. Every agent in T3 can start threads with T3's own tools, and
// nothing counts them. One that goes back to a thread iii started is marked in its chat, so that a
// person sees a line of them and can stop each. It is a mark for the eye and holds nobody back.
import { Effect } from "effect";

import { FROM_III } from "../ids.ts";
import { line } from "../limits.ts";
import { threadAbove } from "../t3/list.ts";
import type { T3List } from "../t3/list.ts";
import { remark } from "./chat.ts";
import type { Chat, Work } from "./chat.ts";
import { entryOf, isCopy, sessionOf } from "./ids.ts";
import { beganBy, keepBeganBy } from "./record.ts";
import { parentIn } from "./thread.ts";
import type { ThreadView } from "./thread.ts";

const MARK = "↳ ";

/** What the chat is called for as long as no person names it. */
export const titleOf = ({ beganBy: parent }: Chat, { title }: ThreadView) =>
  parent === undefined ? title : line(`${MARK}${title}`);

/**
 * Notes the thread whose agent began this one, when that one was started from iii or is noted
 * itself. Asked again with each new run: the other chat may have been read later than this one.
 */
export const findParent = (
  chat: Chat,
  view: ThreadView,
  list: T3List
): Work<void> =>
  Effect.gen(function* finding() {
    const { runsAsked, sessionId, threadId } = chat;
    const { size } = view.runs;
    if (
      chat.beganBy !== undefined ||
      runsAsked === size ||
      !isCopy(sessionId)
    ) {
      return;
    }
    if (runsAsked === undefined) {
      chat.beganBy = yield* beganBy(sessionId);
    }
    const sender = parentIn(view);
    const parent = sender === undefined ? undefined : threadAbove(list, sender);
    if (
      chat.beganBy === undefined &&
      parent !== undefined &&
      parent !== threadId &&
      (parent.startsWith(FROM_III) ||
        (yield* beganBy(sessionOf(parent))) !== undefined)
    ) {
      yield* keepBeganBy(sessionId, parent);
      chat.beganBy = parent;
    }
    chat.runsAsked = size;
  });

/** Says in the chat which thread began this one; T3's list has the others' titles. */
export const sayParent = (chat: Chat, list: T3List): Work<void> =>
  Effect.gen(function* saying() {
    const { beganBy: parent, deleted, shown, threadId } = chat;
    const id = entryOf(threadId, "began-by");
    if (parent === undefined || deleted || shown?.has(id) !== false) {
      return;
    }
    const title = list.threads.get(parent)?.title;
    const other =
      title === undefined ? "another thread" : `the thread “${title}”`;
    yield* remark(
      chat,
      id,
      `An agent in ${other} of T3 Code started this one. The first of them was started from iii.`
    );
  });
