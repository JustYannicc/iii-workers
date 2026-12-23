// Before anything is written into a chat: is it there, what does it show already, and which turn
// does the harness run for it. This worker may have started anew, or iii was away.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";

import type { ModelChoice } from "../t3/wire.ts";
import { entriesIn, looks } from "./chat.ts";
import type { Chat, Work } from "./chat.ts";
import { AGENT, isCopy } from "./ids.ts";
import { fateOf, isThere, keepFate, stopOf } from "./record.ts";
import {
  chatAbout,
  deleteChat,
  ensureChat,
  patchMeta,
  turnStatus,
} from "./stock.ts";
import type { ThreadView } from "./thread.ts";

/** A model as the console names it. */
export const modelKey = ({
  instanceId,
  model,
}: Pick<ModelChoice, "instanceId" | "model">) => `${instanceId}::${model}`;

const TITLE = "t3_title";
const MODEL = "t3_model";

const Told = Schema.Struct({
  [MODEL]: Schema.optional(Schema.String),
  [TITLE]: Schema.optional(Schema.String),
});
const readTold = Schema.decodeUnknownOption(Told);

/** The title and model of T3's this chat was last given, as the chat itself keeps them. */
export const toldIn = (metadata: Parameters<typeof readTold>[0]) => {
  const told = Option.getOrUndefined(readTold(metadata));
  return { model: told?.[MODEL], title: told?.[TITLE] };
};

/** The turn the harness runs for this chat now, which may have ended without this worker. */
const readTurn = (chat: Chat): Work<void> =>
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
      chat.turn = running === undefined ? undefined : { id: running };
    }
  });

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
    if (!isRetitled && !isMoved) {
      return;
    }
    const about = yield* call(chatAbout, { session_id: chat.sessionId });
    const isTheirs =
      about !== null &&
      about.meta.title !== told?.title &&
      (told?.title !== undefined || isCopy(chat.sessionId));
    yield* call(patchMeta, {
      session_id: chat.sessionId,
      set: {
        [TITLE]: view.title,
        ...(isMoved ? { [MODEL]: model, model } : undefined),
      },
      touch: false,
      ...(isRetitled && !isTheirs ? { title: view.title } : undefined),
    });
    chat.told = { model, title: view.title };
  });

/** The chat is there and read; false for one a person deleted, which stays away for good. */
export const prepare = (chat: Chat, view: ThreadView): Work<boolean> =>
  Effect.gen(function* preparing() {
    if (chat.deleted) {
      return false;
    }
    if (chat.shown === undefined) {
      const fate = yield* fateOf(chat.sessionId);
      chat.stop ??= yield* stopOf(chat.sessionId);
      if (fate === "deleted") {
        chat.deleted = true;
        return false;
      }
      const model = view.model === undefined ? undefined : modelKey(view.model);
      const { created, meta } = yield* call(ensureChat, {
        harness: AGENT,
        metadata: {
          agent: AGENT,
          t3_thread: chat.threadId,
          [TITLE]: view.title,
          ...(model === undefined ? undefined : { [MODEL]: model, model }),
        },
        session_id: chat.sessionId,
        title: view.title,
      });
      if (created && isThere(fate)) {
        // It was there before, so a person deleted it while this worker was away.
        chat.deleted = true;
        yield* keepFate(chat.sessionId, "deleted");
        yield* call(deleteChat, { session_id: chat.sessionId });
        return false;
      }
      if (!isThere(fate)) {
        yield* keepFate(chat.sessionId, "shown");
      }
      chat.told = toldIn(meta.metadata);
      yield* readTurn(chat);
      const entries = created ? [] : yield* entriesIn(chat.sessionId);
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
