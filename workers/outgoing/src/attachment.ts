// A file that was attached in the chat, from session-manager.
import { Effect } from "effect";
import { call } from "iii-effect";

import type { Chat } from "./chat.ts";
import { NotPut } from "./contracts.ts";
import type { File, Room } from "./file.ts";
import { sha256 } from "./note.ts";
import { chatFailed } from "./record.ts";
import { getAttachment } from "./stock.ts";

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
      return yield* new NotPut({
        explanation: "This chat has no such attachment.",
        reason: "not_found",
      });
    }
    return found;
  });

export const attachedFile = (chat: Chat, id: string, room: Room) =>
  Effect.gen(function* reading() {
    // Its size first, without the bytes: an answer too large for one message of the engine would
    // cost session-manager its connection.
    const { attachment } = yield* attachmentOf(chat.session, id, false);
    yield* room(attachment.size);
    const { data } = yield* attachmentOf(chat.session, id, true);
    const bytes = Buffer.from(data ?? "", "base64");
    if (
      sha256(bytes) !== attachment.sha256 ||
      bytes.byteLength !== attachment.size
    ) {
      return yield* new NotPut({
        explanation:
          "The file's bytes are not the ones that were attached, by their checksum.",
        reason: "changed",
      });
    }
    const file: File = {
      at: attachment.created_at,
      bytes,
      mime: attachment.mime,
      name: attachment.name,
      source: "attachment",
    };
    return file;
  });
