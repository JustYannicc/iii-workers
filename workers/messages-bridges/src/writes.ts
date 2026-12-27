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
import { isEdit, relation } from "./history-map.ts";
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
import type { RoomEvent } from "./matrix.ts";
import { selfOf } from "./portals.ts";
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
        }),
        [input.text]
      );
    }
    // The file's name stands for a caption that is not there.
    const words = [input.text ?? "", file.file_name];
    const data = Buffer.from(file.base64, "base64");
    const url = yield* writeAs(
      input,
      upload({
        data,
        name: file.file_name,
        type: file.mime_type,
      }),
      words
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
      }),
      words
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
 * The kinds of message an edit replaces, keeping the kind. Anything else would lose what it is or
 * carries (an image, a video, audio, a file, a sticker, a location), since the replacement holds
 * text alone; and a notice is what a bridge writes for a message it could not show, whose edit the
 * bridge drops while the homeserver accepts it (mautrix-go v0.34.0 bridgev2/portal.go L1299-1301,
 * with `bridge_notices` off as shipped).
 */
const TEXT_KINDS: ReadonlySet<unknown> = new Set(["m.text", "m.emote"]);

/** Why neither an edit nor a deletion of an event changes a message on the network, if so. */
const whyNoMessage = (original: RoomEvent) => {
  if (original.unsigned?.redacted_because !== undefined) {
    return { route: "not_possible", why: "the message was deleted" } as const;
  }
  return isEdit(original)
    ? ({
        route: "not_possible",
        why: "this is an edit of another message; name the message it changed",
      } as const)
    : undefined;
};

/** Why an edit of `original` would not change the message on the network, if it would not. */
const whyNotEdited = (original: RoomEvent) => {
  const none = whyNoMessage(original);
  if (none !== undefined) {
    return none;
  }
  const plainText =
    original.type === "m.room.message" &&
    TEXT_KINDS.has(original.content.msgtype);
  return plainText
    ? undefined
    : ({
        route: "another_route",
        why: "only plain text is edited here; a message with a file, a location or anything else is edited in the network's own app",
      } as const);
};

/**
 * The message a write changes, read on the homeserver, which reaches nobody: only one the account
 * sent. A bridge hands a deletion on under the message's own sender, and where the person is a
 * group's admin WhatsApp then deletes what somebody else wrote.
 */
const ownEvent = (input: {
  readonly account: string;
  readonly chat: string;
  readonly message: string;
}) =>
  Effect.gen(function* reading() {
    const { user } = yield* Machine;
    const original = yield* event(input.chat, input.message);
    if (!selfOf(user, input.account)(original.sender)) {
      return yield* new Refused({
        backend: BACKEND,
        reason:
          "this account did not send that message, as far as its bridge says, so it is left as it is",
      });
    }
    return original;
  });

/** Refuses to change a message, for the network of its chat. */
const leftAsItIs = (
  operation: "delete" | "edit",
  chat: string,
  {
    route,
    why,
  }: {
    readonly route: "another_route" | "not_possible";
    readonly why: string;
  }
) =>
  Effect.gen(function* refusing() {
    const portal = yield* onePortal(chat);
    return yield* refuse(operation, route, why, portal.info.network);
  });

export const editLive = implement(edit, (input) =>
  Effect.gen(function* editing() {
    yield* fromHub("bridges");
    yield* writeAs(
      input,
      Effect.gen(function* replacing() {
        const original = yield* ownEvent(input);
        const refusal = whyNotEdited(original);
        if (refusal !== undefined) {
          return yield* leftAsItIs("edit", input.chat, refusal);
        }
        const msgtype = String(original.content.msgtype);
        return yield* sendEvent(input.chat, "m.room.message", {
          body: `* ${input.text}`,
          "m.new_content": { body: input.text, msgtype },
          "m.relates_to": { event_id: input.message, rel_type: "m.replace" },
          msgtype,
        });
      }),
      [input.text]
    );
    return DONE;
  })
);

export const deleteLive = implement(remove, (input) =>
  Effect.gen(function* deleting() {
    yield* fromHub("bridges");
    if (input.for_everyone === false) {
      return yield* leftAsItIs("delete", input.chat, {
        route: "another_route",
        why: "the network's own app deletes a message for its owner alone; here a message is unsent for everyone",
      });
    }
    yield* writeAs(
      input,
      Effect.gen(function* unsending() {
        const refusal = whyNoMessage(yield* ownEvent(input));
        if (refusal !== undefined) {
          return yield* leftAsItIs("delete", input.chat, refusal);
        }
        return yield* redact(input.chat, input.message);
      })
    );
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
      if (own.length === 0) {
        return yield* new Refused({
          backend: BACKEND,
          reason:
            "no such reaction of this account's was found on the message here, so none was taken away; one set in the network's own app is taken away there",
        });
      }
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
