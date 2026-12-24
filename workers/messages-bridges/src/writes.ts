// What the hub writes through the homeserver, which the bridge passes on to the network as the
// signed-in account: sending (text, a file, a reply), editing (`m.replace`), unsending (a
// redaction), reacting, and marking read (read markers, which the bridge sends as a receipt). Each
// is a send approved at its hub function (`approvedBy`), so it answers the hub alone (`fromHub`)
// and asks nobody again.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { Refused } from "messages/backend";
import { fromHub } from "messages/hub-only";

import { edit, markRead, react, remove, send } from "./contracts.ts";
import { relation } from "./history-map.ts";
import { BACKEND } from "./http.ts";
import { Machine } from "./machine.ts";
import {
  event,
  messages,
  reactionsTo,
  readUpTo,
  redact,
  sendEvent,
  upload,
} from "./matrix.ts";
import { note, onePortal, refuse } from "./shared.ts";
import type { In } from "./shared.ts";
import { writeAs } from "./write-account.ts";

const DONE = { done: true as const };

/** The message type a file goes as, by its type. */
const msgtypeOf = (mime: string) => {
  if (mime.startsWith("image/")) {
    return "m.image";
  }
  if (mime.startsWith("video/")) {
    return "m.video";
  }
  if (mime.startsWith("audio/")) {
    return "m.audio";
  }
  return "m.file";
};

/** Sends a message: a file goes up to the homeserver's media store first, with text as its caption. */
const sendMessage = (input: In<typeof send>) =>
  Effect.gen(function* sending() {
    const reply =
      input.reply_to === undefined
        ? {}
        : { "m.relates_to": { "m.in_reply_to": { event_id: input.reply_to } } };
    const file = input.attachment;
    if (file === undefined) {
      if (input.text === undefined || input.text === "") {
        return yield* new Refused({
          backend: BACKEND,
          reason: "a message needs text or a file",
        });
      }
      return yield* writeAs(
        input,
        sendEvent(input.chat, "m.room.message", {
          body: input.text,
          msgtype: "m.text",
          ...reply,
        })
      );
    }
    const data = Buffer.from(file.base64, "base64");
    const url = yield* writeAs(
      input,
      upload({
        data,
        name: file.file_name,
        type: file.mime_type,
      })
    );
    return yield* writeAs(
      input,
      sendEvent(input.chat, "m.room.message", {
        // A caption is the body beside the file's own name (Matrix 1.10).
        body: input.text ?? file.file_name,
        filename: file.file_name,
        info: { mimetype: file.mime_type, size: data.byteLength },
        msgtype: msgtypeOf(file.mime_type),
        url,
        ...reply,
      })
    );
  });

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sendingFromHub() {
    yield* fromHub("bridges");
    const message = yield* sendMessage(input);
    yield* note({
      file: input.attachment !== undefined,
    });
    return { chat: input.chat, message };
  })
);

/**
 * The kinds of message an edit replaces as plain text, keeping the kind. An image, a video, audio,
 * a file or a sticker would lose what it carries: its replacement holds text alone.
 */
const TEXT_KINDS: ReadonlySet<unknown> = new Set([
  "m.text",
  "m.notice",
  "m.emote",
]);

export const editLive = implement(edit, (input) =>
  Effect.gen(function* editing() {
    yield* fromHub("bridges");
    yield* writeAs(
      input,
      Effect.gen(function* replacing() {
        // Read on the homeserver, which reaches nobody: what the edit would replace.
        const original = yield* event(input.chat, input.message);
        const kind = original.content.msgtype;
        if (original.unsigned?.redacted_because !== undefined) {
          const portal = yield* onePortal(input.chat);
          return yield* refuse(
            "edit",
            "not_possible",
            "the message was deleted",
            portal.info.network
          );
        }
        if (original.type !== "m.room.message" || !TEXT_KINDS.has(kind)) {
          const portal = yield* onePortal(input.chat);
          return yield* refuse(
            "edit",
            "another_route",
            "a message with a file is edited in the network's own app; here an edit replaces it with text alone",
            portal.info.network
          );
        }
        const msgtype = String(kind);
        return yield* sendEvent(input.chat, "m.room.message", {
          body: `* ${input.text}`,
          "m.new_content": { body: input.text, msgtype },
          "m.relates_to": { event_id: input.message, rel_type: "m.replace" },
          msgtype,
        });
      })
    );
    return DONE;
  })
);

export const deleteLive = implement(remove, (input) =>
  Effect.gen(function* deleting() {
    yield* fromHub("bridges");
    if (input.for_everyone === false) {
      const portal = yield* onePortal(input.chat);
      return yield* refuse(
        "delete",
        "another_route",
        "the network's own app deletes a message for its owner alone; here a message is unsent for everyone",
        portal.info.network
      );
    }
    yield* writeAs(input, redact(input.chat, input.message));
    return DONE;
  })
);

export const reactLive = implement(react, (input) =>
  Effect.gen(function* reacting() {
    yield* fromHub("bridges");
    if (input.remove === true) {
      // Taking a reaction away is redacting the account's own reaction event with that key.
      const { user } = yield* Machine;
      const found = yield* writeAs(
        input,
        reactionsTo(input.chat, input.message)
      );
      const own = found.chunk.filter(
        (each) => each.sender === user && relation(each).key === input.reaction
      );
      yield* Effect.forEach(
        own,
        (each) => writeAs(input, redact(input.chat, each.event_id)),
        {
          discard: true,
        }
      );
      yield* note({ removed: own.length });
      return DONE;
    }
    yield* writeAs(
      input,
      sendEvent(input.chat, "m.reaction", {
        "m.relates_to": {
          event_id: input.message,
          key: input.reaction,
          rel_type: "m.annotation",
        },
      })
    );
    return DONE;
  })
);

export const markReadLive = implement(markRead, (input) =>
  Effect.gen(function* marking() {
    yield* fromHub("bridges");
    const upTo =
      input.message ??
      (yield* writeAs(
        input,
        messages(input.chat, { dir: "b", from: undefined, limit: 1 })
      )).chunk[0]?.event_id;
    if (upTo === undefined) {
      return DONE;
    }
    yield* writeAs(input, readUpTo(input.chat, upTo));
    return DONE;
  })
);
