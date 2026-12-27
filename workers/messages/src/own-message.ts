// Which message an edit or a deletion is about, checked against the network before anything is
// done. An id says nothing to the person who approves it, so the call shows when the message was
// sent and how its text begins, and the hub reads the message and holds both to it. It also has to
// be the person's own: where they are an admin, a network lets them delete somebody else's.
import { Effect } from "effect";

import { hidingFrom, reader } from "./agents.ts";
import { ask } from "./backends.ts";
import { split } from "./ids.ts";
import { NotWhatWasShown } from "./model.ts";

/** A text up to this long is shown whole; of a longer one at least this much. */
const ENOUGH = 30;
/** What a refusal says of a text: enough to pass on as it is, never half a character. */
const START = /^.{0,60}/su;

/** Whether `shown` is how `text` begins, and enough of it to tell the message by. */
const begins = (text: string, shown: string) => {
  const [whole, start] = [text.trim(), shown.trim()];
  return whole === start || (start.length >= ENOUGH && whole.startsWith(start));
};

/** The message a write changes, after checking that it is the person's own and the one shown. */
export const checkedMessage = (input: {
  readonly chat: string;
  readonly message: string;
  readonly message_text?: string;
  readonly network: string;
  readonly sent_at: string;
}) =>
  Effect.gen(function* checking() {
    const { backend, native } = yield* split(input.chat);
    const { message } = yield* ask(backend, (b) => b.get, {
      chat: native,
      message: input.message,
    });
    const differs = (field: string, shown: string, actual: string) =>
      new NotWhatWasShown({ actual, field, id: input.message, shown });
    if (!message.from_me) {
      return yield* differs("message", "the person's own", "somebody else's");
    }
    if (message.deleted === true) {
      return yield* differs("message", "one that is there", "a deleted one");
    }
    if (message.sent_at !== input.sent_at) {
      return yield* differs("sent_at", input.sent_at, message.sent_at);
    }
    // Its text may go unsaid only by a caller who cannot know it; the line then says so.
    if (
      input.message_text === undefined &&
      (yield* reader).closed(input.network)
    ) {
      return;
    }
    const { message_text: shown = "" } = input;
    const { text = "" } = message;
    if (!begins(text, shown)) {
      return yield* differs("message_text", shown, START.exec(text)?.[0] ?? "");
    }
  }).pipe(hidingFrom(input.network));
