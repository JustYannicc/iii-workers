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
  messages,
  reactionsTo,
  readUpTo,
  redact,
  sendEvent,
  upload,
} from "./matrix.ts";
import { note, onePortal, refuse } from "./shared.ts";
import type { In } from "./shared.ts";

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
      return yield* sendEvent(input.chat, "m.room.message", {
        body: input.text,
        msgtype: "m.text",
        ...reply,
      });
    }
    const data = Buffer.from(file.base64, "base64");
    const url = yield* upload({
      data,
      name: file.file_name,
      type: file.mime_type,
    });
    return yield* sendEvent(input.chat, "m.room.message", {
      // A caption is the body beside the file's own name (Matrix 1.10).
      body: input.text ?? file.file_name,
      filename: file.file_name,
      info: { mimetype: file.mime_type, size: data.byteLength },
      msgtype: msgtypeOf(file.mime_type),
      url,
      ...reply,
    });
  });

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sendingFromHub() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    const message = yield* sendMessage(input);
    yield* note({
      file: input.attachment !== undefined,
      network: portal.info.network,
    });
    return { chat: input.chat, message };
  })
);

export const editLive = implement(edit, (input) =>
  Effect.gen(function* editing() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    yield* sendEvent(input.chat, "m.room.message", {
      body: `* ${input.text}`,
      "m.new_content": { body: input.text, msgtype: "m.text" },
      "m.relates_to": { event_id: input.message, rel_type: "m.replace" },
      msgtype: "m.text",
    });
    yield* note({ network: portal.info.network });
    return DONE;
  })
);

export const deleteLive = implement(remove, (input) =>
  Effect.gen(function* deleting() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    if (input.for_everyone === false) {
      return yield* refuse(
        "delete",
        "another_route",
        "the network's own app deletes a message for its owner alone; here a message is unsent for everyone",
        portal.info.network
      );
    }
    yield* redact(input.chat, input.message);
    yield* note({ network: portal.info.network });
    return DONE;
  })
);

export const reactLive = implement(react, (input) =>
  Effect.gen(function* reacting() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    if (input.remove === true) {
      // Taking a reaction away is redacting the account's own reaction event with that key.
      const { user } = yield* Machine;
      const found = yield* reactionsTo(input.chat, input.message);
      const own = found.chunk.filter(
        (each) => each.sender === user && relation(each).key === input.reaction
      );
      yield* Effect.forEach(own, (each) => redact(input.chat, each.event_id), {
        discard: true,
      });
      yield* note({ network: portal.info.network, removed: own.length });
      return DONE;
    }
    yield* sendEvent(input.chat, "m.reaction", {
      "m.relates_to": {
        event_id: input.message,
        key: input.reaction,
        rel_type: "m.annotation",
      },
    });
    yield* note({ network: portal.info.network });
    return DONE;
  })
);

export const markReadLive = implement(markRead, (input) =>
  Effect.gen(function* marking() {
    yield* fromHub("bridges");
    const portal = yield* onePortal(input.chat);
    const upTo =
      input.message ??
      (yield* messages(input.chat, { dir: "b", from: undefined, limit: 1 }))
        .chunk[0]?.event_id;
    if (upTo === undefined) {
      return DONE;
    }
    yield* readUpTo(input.chat, upTo);
    yield* note({ network: portal.info.network });
    return DONE;
  })
);
