import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { Bucket, keep, requireRoom } from "./bucket.ts";
import { callingChat, chatFailed } from "./chat.ts";
import { NotPut, put } from "./contracts.ts";
import { chatMark, sha256, shownMime, shownName, writeNote } from "./note.ts";
import { MB, settings } from "./settings.ts";
import { getAttachment } from "./stock.ts";

const notHere = () =>
  new NotPut({
    explanation: "This chat has no such attachment.",
    reason: "not_found",
  });

/** An attachment of `session`: what session-manager says of it, and the bytes when asked for. */
const attachmentOf = (session: string, id: string, withBytes: boolean) =>
  Effect.gen(function* asking() {
    const found = yield* call(getAttachment, {
      attachment_id: id,
      include_data: withBytes,
      session_id: session,
    }).pipe(Effect.mapError(chatFailed));
    // The chat is asked for by name, and the answer must still say that the file is its own.
    if (
      found === null ||
      found.attachment.session_id !== session ||
      found.attachment.attachment_id !== id
    ) {
      return yield* notHere();
    }
    return found;
  });

export const putLive = implement(put, ({ from }) =>
  Effect.gen(function* putHandler() {
    const log = yield* EvlogLogger;
    const session = yield* callingChat(from.attachment);
    const mark = chatMark(session);
    log.set({ outgoing: { chat: mark, source: "attachment" } });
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

    // One file at a time: two calls must not pass a limit together, and each file is held in
    // memory whole while it moves.
    return yield* turn.withPermits(1)(
      Effect.gen(function* handingOn() {
        // Its size first, without the bytes: an answer too large for one message of the engine
        // would cost session-manager its connection.
        const { attachment } = yield* attachmentOf(
          session,
          from.attachment,
          false
        );
        log.set({ outgoing: { size: attachment.size } });
        // A file larger than a chat's space, or than all of it, never fits, however long one waits.
        const most = Math.min(
          limits.maxFileMb,
          limits.maxChatMb,
          limits.maxBucketMb
        );
        if (attachment.size > most * MB) {
          return yield* new NotPut({
            explanation: `The file is larger than ${most} MB, the most an agent may hand on.`,
            reason: "too_large",
          });
        }
        yield* requireRoom({
          mark,
          maxBucketMb: limits.maxBucketMb,
          maxChatMb: limits.maxChatMb,
          size: attachment.size,
        });

        const { data } = yield* attachmentOf(session, from.attachment, true);
        const bytes = Buffer.from(data ?? "", "base64");
        const digest = sha256(bytes);
        if (
          digest !== attachment.sha256 ||
          bytes.byteLength !== attachment.size
        ) {
          return yield* new NotPut({
            explanation:
              "The file's bytes are not the ones that were attached, by their checksum.",
            reason: "changed",
          });
        }

        const filename = shownName(attachment.name);
        const size = bytes.byteLength;
        const key = yield* keep({
          bytes,
          digest,
          mark,
          metadata: writeNote({
            at: new Date(attachment.created_at).toISOString(),
            chat: mark,
            filename,
            mime: shownMime(attachment.mime),
            sha256: digest,
            size,
            source: "attachment",
            v: 1,
          }),
        });
        return { filename, key, sha256: digest, size };
      })
    );
  })
);
