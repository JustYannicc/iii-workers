// A chat's messages through Beeper Desktop's API: history, search, sending, editing, deleting,
// reacting, and the bytes of attachments. Each answers only the hub (`fromHub`), which asked the
// person for a write others see; a write does its work in a function of its own below that.
import { given } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";
import { Refused } from "messages/backend";
import { fromHub } from "messages/hub-only";

import type { Capabilities } from "./beeper.ts";
import {
  attachmentRef,
  BeeperMessage,
  cursors,
  message,
  pageOf,
} from "./beeper.ts";
import { BACKEND, done, download, json, refuse } from "./client.ts";
import {
  attachment,
  edit,
  get,
  list,
  react,
  remove,
  search,
  send,
} from "./contracts.ts";
import { settings } from "./settings.ts";
import {
  chatPath,
  DIRECTION,
  messagePath,
  newestFirst,
  note,
} from "./shared.ts";
import type { In } from "./shared.ts";
import { writeChat } from "./write-chat.ts";

export const listLive = implement(list, (input) =>
  Effect.gen(function* listing() {
    yield* fromHub("beeper");
    const page = yield* json(
      {
        method: "GET",
        params: chatPath(input.chat).params,
        path: `${chatPath(input.chat).path}/messages`,
        query: {
          cursor: input.cursor,
          direction:
            input.cursor === undefined
              ? undefined
              : DIRECTION[input.direction ?? "older"],
        },
      },
      pageOf(BeeperMessage)
    );
    yield* note({ listed: page.items.length });
    return {
      messages: page.items.map(message).toSorted(newestFirst),
      ...cursors(page),
    };
  })
);

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searching() {
    yield* fromHub("beeper");
    const page = yield* json(
      {
        method: "GET",
        path: "/v1/messages/search",
        query: {
          accountIDs: input.account,
          chatIDs: input.chat,
          cursor: input.cursor,
          dateAfter: input.after,
          dateBefore: input.before,
          direction: input.cursor === undefined ? undefined : "before",
          limit: input.limit ?? 20,
          mediaTypes: input.media,
          query: input.query,
          sender: input.from,
        },
      },
      pageOf(BeeperMessage)
    );
    yield* note({ found: page.items.length });
    return {
      messages: page.items.map(message).toSorted(newestFirst),
      ...cursors(page),
    };
  })
);

export const getLive = implement(get, (input) =>
  Effect.gen(function* getting() {
    yield* fromHub("beeper");
    const found = yield* json(
      { method: "GET", ...messagePath(input.chat, input.message) },
      BeeperMessage
    );
    return { message: message(found) };
  })
);

/**
 * Refuses what this chat's network does not allow, as its bridge declares it (Reddit and SMS do
 * not edit, for one), before Beeper is asked. A capability the bridge does not declare is tried.
 */
const allows = (
  input: { readonly chat: string; readonly account: string },
  what: keyof typeof Capabilities.Type,
  operation: string
) =>
  Effect.gen(function* checking() {
    const found = yield* writeChat(input);
    const level = found.capabilities?.[what];
    return level !== undefined && level <= 0
      ? yield* refuse(
          operation,
          "not_possible",
          "the network does not allow it in this chat",
          found.network
        )
      : undefined;
  });

/** Sends a message, unguarded: only after `fromHub`: a file goes up first. */
const sendMessage = (input: In<typeof send>) =>
  Effect.gen(function* sending() {
    if (input.text === undefined && input.attachment === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "give text, an attachment, or both",
      });
    }
    yield* input.reply_to === undefined
      ? writeChat(input)
      : allows(input, "reply", "send");
    // A file goes up first; the message then names what Beeper stored.
    const upload =
      input.attachment === undefined
        ? undefined
        : yield* json(
            {
              body: {
                content: input.attachment.base64,
                fileName: input.attachment.file_name,
                mimeType: input.attachment.mime_type,
              },
              method: "POST",
              path: "/v1/assets/upload/base64",
            },
            Schema.Struct({
              error: Schema.optionalKey(Schema.String),
              uploadID: Schema.optionalKey(Schema.String),
            })
          );
    if (upload !== undefined && upload.uploadID === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason: upload.error ?? "Beeper Desktop did not take the file",
      });
    }
    if (upload !== undefined) {
      yield* writeChat(input);
    }
    const sent = yield* json(
      {
        body: given({
          attachment:
            upload?.uploadID === undefined || input.attachment === undefined
              ? undefined
              : {
                  fileName: input.attachment.file_name,
                  mimeType: input.attachment.mime_type,
                  uploadID: upload.uploadID,
                },
          replyToMessageID: input.reply_to,
          text: input.text,
        }),
        method: "POST",
        params: chatPath(input.chat).params,
        path: `${chatPath(input.chat).path}/messages`,
      },
      Schema.Struct({ chatID: Schema.String, pendingMessageID: Schema.String })
    );
    yield* note({
      attachment: input.attachment?.mime_type,
      reply: input.reply_to !== undefined,
    });
    return { chat: sent.chatID, message: sent.pendingMessageID };
  });

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sendingApproved() {
    yield* fromHub("beeper");
    return yield* sendMessage(input);
  })
);

/** Edits a message, unguarded: only after `fromHub`, where the chat's network allows it. */
const editMessage = (input: In<typeof edit>) =>
  Effect.gen(function* editing() {
    yield* allows(input, "edit", "edit");
    return yield* done({
      body: { text: input.text },
      method: "PUT",
      ...messagePath(input.chat, input.message),
    });
  });

export const editLive = implement(edit, (input) =>
  Effect.gen(function* editingApproved() {
    yield* fromHub("beeper");
    return yield* editMessage(input);
  })
);

/** Deletes a message, unguarded: only after `fromHub`: for everyone unless told otherwise. */
const deleteMessage = (input: In<typeof remove>) =>
  Effect.gen(function* deleting() {
    yield* allows(input, "delete", "delete");
    return yield* done({
      method: "DELETE",
      ...messagePath(input.chat, input.message),
      query: { forEveryone: input.for_everyone ?? true },
    });
  });

export const deleteLive = implement(remove, (input) =>
  Effect.gen(function* deletingApproved() {
    yield* fromHub("beeper");
    return yield* deleteMessage(input);
  })
);

/** Reacts to a message, or takes the reaction away by its key, unguarded: only after `fromHub`. */
const reactToMessage = (input: In<typeof react>) =>
  Effect.gen(function* reacting() {
    yield* allows(input, "reaction", "react");
    return yield* input.remove === true
      ? done({
          method: "DELETE",
          params: {
            ...messagePath(input.chat, input.message).params,
            reaction: input.reaction,
          },
          path: `${messagePath(input.chat, input.message).path}/reactions/{reaction}`,
        })
      : done({
          body: { reactionKey: input.reaction },
          method: "POST",
          params: messagePath(input.chat, input.message).params,
          path: `${messagePath(input.chat, input.message).path}/reactions`,
        });
  });

export const reactLive = implement(react, (input) =>
  Effect.gen(function* reactingApproved() {
    yield* fromHub("beeper");
    return yield* reactToMessage(input);
  })
);

export const attachmentLive = implement(attachment, (input) =>
  Effect.gen(function* fetching() {
    yield* fromHub("beeper");
    const { mostAttachmentMegabytes } = yield* settings.get;
    const most = Math.min(
      input.most_bytes ?? Number.POSITIVE_INFINITY,
      mostAttachmentMegabytes * 1_000_000
    );
    const ref = attachmentRef(input.attachment);
    if (Option.isNone(ref)) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "not an attachment id a message gave out",
      });
    }
    // The address is read from the message again, never taken from the caller.
    const [chatId, messageId, index] = ref.value;
    const held = yield* json(
      { method: "GET", ...messagePath(chatId, messageId) },
      BeeperMessage
    );
    const address = held.attachments?.[index]?.srcURL;
    if (address === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason: "the message no longer has that attachment",
      });
    }
    // Connect refuses an answer larger than it hands on before it reaches this worker.
    const file = yield* download({
      method: "GET",
      path: "/v1/assets/serve",
      query: { url: address },
    });
    const size = Buffer.byteLength(file.base64, "base64");
    if (size > most) {
      return yield* new Refused({
        backend: BACKEND,
        reason: `the file is ${size} bytes, more than the ${most} allowed: raise most_bytes or mostAttachmentMegabytes`,
      });
    }
    yield* note({ bytes: size, mime_type: file.content_type ?? undefined });
    const fetched = {
      attachment: input.attachment,
      base64: file.base64,
      size_bytes: size,
    };
    return file.content_type === null
      ? fetched
      : { ...fetched, mime_type: file.content_type };
  })
);
