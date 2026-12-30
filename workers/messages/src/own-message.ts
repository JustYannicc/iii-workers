// Which message a write is about, checked against the network before anything is done. An id says
// nothing to the person who approves it, so an edit or a deletion shows when the message was sent
// and how its text begins, and the hub reads the message and holds both to it. It also has to be
// the person's own: where they are an admin, a network lets them delete somebody else's. A reaction
// and a read mark are about anybody's message, and may show how it begins.
import { Effect } from "effect";

import { hidingFrom, reader, refused } from "./agents.ts";
import { ask } from "./backends.ts";
import { split } from "./ids.ts";
import { isStart, isWords } from "./lines.ts";
import { NotWhatWasShown } from "./model.ts";
import type { Message, MessageKind } from "./model.ts";

/** What a refusal says of a text: enough to pass on as it is, never half a character. */
const START = /^.{0,60}/su;

/** Whether `shown` is all of `text`, or a start of it that the line says is one (lines.ts). */
const begins = (text: string, shown: string) =>
  text.trim() === shown.trim() ||
  (isStart(shown) && text.trimStart().startsWith(shown.trimStart()));

/**
 * Whether the network is closed to the caller. Refuses a call that shows any of `fields` of a
 * message there, right or not and before the message is read, so that nothing can be guessed.
 */
const closedTo = (network: string, shows: boolean, fields: string) =>
  Effect.gen(function* deciding() {
    const { closed, decided, why } = yield* reader;
    const isClosed = closed(network);
    if (isClosed && shows) {
      return yield* refused(
        decided
          ? `leave out ${fields}: ${why(network)}`
          : "Messages has not read its settings yet: make the same call again in a moment"
      );
    }
    return isClosed;
  });

/** That a message reads as the call shows it, else what it says. */
const saysSo = (id: string, { text = "" }: Message, shown: string) =>
  begins(text, shown)
    ? Effect.void
    : Effect.fail(
        new NotWhatWasShown({
          actual: START.exec(text.trimStart())?.[0] ?? "",
          field: "message_text",
          id,
          shown,
        })
      );

/**
 * Before a reaction or a read mark: that the message, whoever sent it, reads as the call shows it.
 * A call may leave that out, and the line then says so.
 */
export const checkedWords = ({
  chat,
  message: id,
  message_text: shown,
  network,
}: {
  readonly chat: string;
  readonly message?: string;
  readonly message_text?: string;
  readonly network: string;
}) =>
  Effect.gen(function* checking() {
    if (id === undefined || shown === undefined) {
      return;
    }
    yield* closedTo(network, true, "message_text");
    const { backend, native } = yield* split(chat);
    const { message } = yield* ask(backend, (b) => b.get, {
      chat: native,
      message: id,
    });
    // Its words are gone, which is not the same as having none.
    if (message.deleted === true) {
      return yield* new NotWhatWasShown({
        actual: "a deleted one",
        field: "message",
        id,
        shown: "one that is still there",
      });
    }
    yield* saysSo(id, message, shown);
  }).pipe(hidingFrom(network));

/** The message a write changes, after checking that it is the person's own and the one shown. */
export const checkedMessage = (input: {
  readonly chat: string;
  readonly message: string;
  readonly message_kind?: MessageKind;
  readonly message_text?: string;
  readonly network: string;
  readonly sent_at: string;
}) =>
  Effect.gen(function* checking() {
    const isClosed = yield* closedTo(
      input.network,
      input.message_text !== undefined || input.message_kind !== undefined,
      "message_text and message_kind"
    );
    const { backend, native } = yield* split(input.chat);
    const { message } = yield* ask(backend, (b) => b.get, {
      chat: native,
      message: input.message,
    });
    const differs = (field: string, shown: string, actual: string) =>
      new NotWhatWasShown({ actual, field, id: input.message, shown });
    // One answer for both to a caller who may not know which of them it is.
    if (!message.from_me || message.deleted === true) {
      return yield* differs(
        "message",
        "one the person sent that is still there",
        message.from_me
          ? "a deleted one"
          : "not the person's own, as far as the network says"
      );
    }
    if (message.sent_at !== input.sent_at) {
      return yield* differs("sent_at", input.sent_at, message.sent_at);
    }
    // Its text goes unsaid only by a caller who cannot know it; the line then says so.
    if (isClosed) {
      return { isClosed, message };
    }
    yield* saysSo(input.message, message, input.message_text ?? "");
    return { isClosed, message };
  }).pipe(hidingFrom(input.network));

/** Its kind, or, of a text with an attachment, that one's: a deletion takes both. */
const kindOf = ({ attachments, kind }: Message) =>
  isWords(kind) ? (attachments[0]?.kind ?? "text") : kind;

/**
 * Before a deletion: that the call shows what goes with the message beside its words, which is lost
 * with it. Only a caller who may not read the network leaves that unsaid, and the line says so.
 */
export const checkedKind = (
  {
    message: id,
    message_kind: shown = "text",
  }: { readonly message: string; readonly message_kind?: MessageKind },
  { isClosed, message }: Effect.Success<ReturnType<typeof checkedMessage>>
) => {
  const actual = kindOf(message);
  return isClosed || shown === actual || (isWords(shown) && isWords(actual))
    ? Effect.void
    : Effect.fail(
        new NotWhatWasShown({ actual, field: "message_kind", id, shown })
      );
};
