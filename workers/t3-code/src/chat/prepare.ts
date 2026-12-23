// Before anything is written into a chat: is it there, what does it show already, and which turn
// does the harness run for it. This worker may have started anew, or iii was away.
import { Clock, Effect } from "effect";
import { call } from "iii-effect";

import { cardsGone } from "./allowance.ts";
import { readOpen } from "./asking.ts";
import { costOf, entriesIn, isFull, looks, spend, takeUp } from "./chat.ts";
import type { Chat, Work } from "./chat.ts";
import { AGENT, isCopy } from "./ids.ts";
import { fateOf, isThere, keepFate, stopOf, writtenInto } from "./record.ts";
import {
  chatAbout,
  deleteChat,
  ensureChat,
  patchMeta,
  turnStatus,
} from "./stock.ts";
import type { ThreadView } from "./thread.ts";
import { MODEL, MODEL_AT, modelKey, TITLE, toldIn } from "./told.ts";

/** The turn the harness runs for this chat now, which may have ended without this worker. */
export const readTurn = (chat: Chat): Work<void> =>
  Effect.gen(function* reading() {
    const before = chat.turn;
    const last = yield* call(turnStatus, { session_id: chat.sessionId });
    if (chat.turn !== before) {
      // The harness handed over another one meanwhile.
      return;
    }
    const running =
      last?.status === "running" ? (last.turn_id ?? undefined) : undefined;
    if (running !== before?.id) {
      takeUp(chat, running === undefined ? undefined : { id: running });
    }
  });

/** Whether a chat titled `title` has that name from a person: T3's last one was another. */
const isNamedByPerson = ({ sessionId, told }: Chat, title: string) =>
  title !== told?.title && (told?.title !== undefined || isCopy(sessionId));

/**
 * Gives the chat T3's title and model when T3 changed them. A name a person gave the chat in iii
 * stays, and the chat keeps its place in the list.
 */
const keepAbout = (chat: Chat, view: ThreadView): Work<void> =>
  Effect.gen(function* keeping() {
    const model = view.model === undefined ? undefined : modelKey(view.model);
    const { told } = chat;
    const isRetitled = told?.title !== view.title;
    const isMoved = model !== undefined && told?.model !== model;
    if ((!isRetitled && !isMoved) || (yield* isFull(chat))) {
      return;
    }
    yield* spend(chat, costOf(view.title));
    const about = yield* call(chatAbout, { session_id: chat.sessionId });
    const now = yield* Clock.currentTimeMillis;
    // A change that came with a message from iii leaves the choices of those that wait there alone.
    const modelAt =
      isMoved && chat.changedTo !== model ? now : (told?.modelAt ?? 0);
    const isNamed = about !== null && isNamedByPerson(chat, about.meta.title);
    yield* call(patchMeta, {
      session_id: chat.sessionId,
      set: {
        [TITLE]: view.title,
        ...(isMoved
          ? { [MODEL]: model, [MODEL_AT]: modelAt, model }
          : undefined),
      },
      touch: false,
      ...(isRetitled && !isNamed ? { title: view.title } : undefined),
    });
    chat.told = {
      model: model ?? told?.model,
      modelAt,
      title: view.title,
    };
  });

/** The chat is there and read; false for one a person deleted, which stays away for good. */
export const prepare = (chat: Chat, view: ThreadView): Work<boolean> =>
  Effect.gen(function* preparing() {
    if (chat.deleted) {
      return false;
    }
    if (chat.shown === undefined || chat.isOld) {
      chat.isOld = false;
      const fate = yield* fateOf(chat.sessionId);
      chat.stop ??= yield* stopOf(chat.sessionId);
      if (fate === "deleted") {
        chat.deleted = true;
        return false;
      }
      const model = view.model === undefined ? undefined : modelKey(view.model);
      const now = yield* Clock.currentTimeMillis;
      const { created, meta } = yield* call(ensureChat, {
        harness: AGENT,
        metadata: {
          agent: AGENT,
          t3_thread: chat.threadId,
          [TITLE]: view.title,
          ...(model === undefined
            ? undefined
            : { [MODEL]: model, [MODEL_AT]: now, model }),
        },
        session_id: chat.sessionId,
        title: view.title,
      });
      if (created && isThere(fate)) {
        // It was there before, so a person deleted it while this worker was away.
        chat.deleted = true;
        yield* keepFate(chat.sessionId, "deleted");
        yield* cardsGone(chat.sessionId);
        yield* call(deleteChat, { session_id: chat.sessionId });
        return false;
      }
      if (fate !== "kept" && fate !== "shown") {
        yield* keepFate(chat.sessionId, "shown");
      }
      chat.told = toldIn(meta.metadata);
      yield* readTurn(chat);
      if (chat.turn !== undefined) {
        yield* readOpen(chat);
      }
      const entries = created ? [] : yield* entriesIn(chat.sessionId);
      chat.drawn = new WeakSet();
      let standing = 0;
      for (const { message } of entries) {
        standing += message === undefined ? 0 : costOf(looks(message));
      }
      // Never less than before: T3 can have the chat read again as often as it likes.
      chat.written = Math.max(
        chat.written,
        standing,
        yield* writtenInto(chat.sessionId)
      );
      chat.shown = new Map(
        entries.map(({ entry_id: id, message }) => [
          id,
          message === undefined ? "" : looks(message),
        ])
      );
    }
    yield* keepAbout(chat, view);
    return true;
  });
