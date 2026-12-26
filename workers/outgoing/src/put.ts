import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { attachedFile } from "./attachment.ts";
import { Bucket, keep, requireRoom } from "./bucket.ts";
import { callingChat } from "./chat.ts";
import type { Chat } from "./chat.ts";
import { NotPut, put } from "./contracts.ts";
import type { From } from "./contracts.ts";
import type { Room } from "./file.ts";
import { downloadOf, pictureOf } from "./from-tab.ts";
import { chatMark, sha256, shownMime, shownName, writeNote } from "./note.ts";
import type { Note } from "./note.ts";
import { MB, settings } from "./settings.ts";

const fileFrom = (chat: Chat, from: From, room: Room) => {
  if ("attachment" in from) {
    return attachedFile(chat, from.attachment, room);
  }
  return "screenshot" in from
    ? pictureOf(chat, from.screenshot.tab, room)
    : downloadOf(chat, from.download, room);
};

export const putLive = implement(put, ({ from }) =>
  Effect.gen(function* putHandler() {
    const log = yield* EvlogLogger;
    const chat = yield* callingChat(from);
    const mark = chatMark(chat.session);
    log.set({ outgoing: { chat: mark, source: Object.keys(from)[0] } });
    // Asked before the values: read the other way round, the defaults could pass for what is stored.
    if (!(yield* settings.loaded)) {
      return yield* new NotPut({
        explanation:
          "The limits have not been read yet. Try again in a moment.",
        reason: "unavailable",
      });
    }
    const limits = yield* settings.get;
    const { turn } = yield* Bucket;

    const room = (size: number) =>
      Effect.gen(function* asking() {
        log.set({ outgoing: { size } });
        // A file larger than a chat's space, or than all of it, never fits, however long one waits.
        const most = Math.min(
          limits.maxFileMb,
          limits.maxChatMb,
          limits.maxBucketMb
        );
        if (size > most * MB) {
          return yield* new NotPut({
            explanation: `The file is larger than ${most} MB, the most an agent may hand on.`,
            reason: "too_large",
          });
        }
        yield* requireRoom({
          mark,
          maxBucketMb: limits.maxBucketMb,
          maxChatMb: limits.maxChatMb,
          size,
        });
      });

    // One file at a time: two calls must not pass a limit together, and each file is held in
    // memory whole while it moves.
    return yield* turn.withPermits(1)(
      Effect.gen(function* handingOn() {
        const file = yield* fileFrom(chat, from, room);
        const digest = sha256(file.bytes);
        const filename = shownName(file.name);
        const size = file.bytes.byteLength;
        const note: Note = {
          at: new Date(file.at).toISOString(),
          chat: mark,
          filename,
          mime: shownMime(file.mime),
          sha256: digest,
          size,
          source: file.source,
          v: 1,
        };
        const key = yield* keep({
          bytes: file.bytes,
          digest,
          mark,
          metadata: writeNote(
            file.page === undefined ? note : { ...note, page: file.page }
          ),
        });
        return { filename, key, sha256: digest, size };
      })
    );
  })
);
