// The hub's writes. Each shows the person who approves it who it is about and on which network,
// in words. Every write another person sees, messages::send to the person's own chat included,
// runs only on the person's approval of exactly that call, spent once (person-approval), and asks
// for it before anything else: before the chat, account, people and file it shows are checked
// against the network, so a call refused there has spent its approval. Writes that reach people
// keep a person's pace, whoever calls. Arranging a chat (archive, mute, pin, low priority) and
// marking it unread change only what the owner sees: no approval. write.ts holds how each runs;
// a file is read from storage here (files.ts).
// The writes no backend carries yet are refused before anybody is asked (not-carried.ts).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { hidingWhy } from "./agents.ts";
import {
  chatsArrange,
  edit,
  markRead,
  markUnread,
  react,
  remove,
  send,
} from "./contracts.ts";
import { bytesOf } from "./files.ts";
import { tag } from "./ids.ts";
import { mayReadChat } from "./networks.ts";
import type { SendInput } from "./operations.ts";
import { checkedKind, checkedMessage, checkedWords } from "./own-message.ts";
import { answerOf, inChat, plainInChat, withoutShown } from "./write.ts";

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sending() {
    // Noted before the approval, so a refused send still says what it was; content never.
    const log = yield* EvlogLogger;
    log.set({
      messages: {
        attachment: input.attachment?.mime_type,
        reply: input.reply_to !== undefined,
      },
    });
    yield* requirePersonApproval(send);
    const { attachment, ...text } = withoutShown(input);
    // Read from storage only once the chat checks out.
    const native: Effect.Effect<
      typeof SendInput.Type,
      Effect.Error<ReturnType<typeof bytesOf>>,
      Effect.Services<ReturnType<typeof bytesOf>>
    > = attachment === undefined
      ? Effect.succeed(text)
      : bytesOf(attachment, "attachment").pipe(
          Effect.map((bytes) => ({ ...text, attachment: bytes }))
        );
    const { answer, backend } = yield* inChat(
      input,
      native,
      (b) => b.send,
      "others"
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const editLive = implement(edit, (input) =>
  Effect.gen(function* editing() {
    yield* requirePersonApproval(edit);
    const { chat, message, text } = input;
    return yield* inChat(
      input,
      checkedMessage(input).pipe(Effect.as({ chat, message, text })),
      (b) => b.edit,
      "others"
    ).pipe(Effect.map(answerOf), hidingWhy(input.network));
  })
);
export const removeLive = implement(remove, (input) =>
  Effect.gen(function* removing() {
    yield* requirePersonApproval(remove);
    // For everyone, always: the call for the person's copy alone was refused before it was asked.
    const { chat, message } = input;
    return yield* inChat(
      input,
      checkedMessage(input).pipe(
        Effect.andThen((found) => checkedKind(input, found)),
        Effect.as({ chat, message })
      ),
      (b) => b.delete,
      "others"
    ).pipe(Effect.map(answerOf), hidingWhy(input.network));
  })
);
export const reactLive = implement(react, (input) =>
  Effect.gen(function* reacting() {
    yield* requirePersonApproval(react);
    const { message_text: _shown, ...asked } = withoutShown(input);
    return yield* inChat(
      input,
      checkedWords(input).pipe(Effect.as(asked)),
      (b) => b.react,
      "others"
    ).pipe(Effect.map(answerOf));
  })
);

export const markReadLive = implement(markRead, (input) =>
  Effect.gen(function* markingRead() {
    yield* requirePersonApproval(markRead);
    const { message_text: _shown, ...asked } = withoutShown(input);
    return yield* inChat(
      input,
      checkedWords(input).pipe(Effect.as(asked)),
      (b) => b.markRead,
      "others"
    ).pipe(Effect.map(answerOf));
  })
);

// Only the owner sees these: archiving, muting, pinning a chat, low priority, marking unread. No
// approval, no pace: so a chat the caller may not read is refused whole, or a caller could try
// titles and people until one is right.
export const arrangeLive = implement(chatsArrange, (input) =>
  Effect.gen(function* arranging() {
    yield* mayReadChat(input.chat);
    return yield* plainInChat(input, (b) => b.arrange, "owner");
  })
);
export const markUnreadLive = implement(markUnread, (input) =>
  Effect.gen(function* marking() {
    yield* mayReadChat(input.chat);
    return yield* plainInChat(input, (b) => b.markUnread, "owner");
  })
);

export const writes = [
  sendLive,
  editLive,
  removeLive,
  reactLive,
  arrangeLive,
  markReadLive,
  markUnreadLive,
] as const;
