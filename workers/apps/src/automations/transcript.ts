// A run's results, read back from the messages the harness hands its model: each call the run made,
// with what it answered. The harness keeps them on disk, so this is all a run needs to go on.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ASK } from "./next.ts";
import type { Result } from "./next.ts";

const Block = Schema.Struct({
  arguments: Schema.optionalKey(Schema.Unknown),
  id: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  type: Schema.String,
});

/** A message of the conversation, as far as a run reads it. */
export const MessageSchema = Schema.Struct({
  content: Schema.Array(Block),
  details: Schema.optionalKey(Schema.Json),
  function_call_id: Schema.optionalKey(Schema.String),
  function_id: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
  role: Schema.String,
});
export type Message = typeof MessageSchema.Type;

const textOf = (message: Message): string =>
  message.content.map((block) => block.text ?? "").join("");

const Denied = Schema.Struct({
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.Literal("denied"),
});
const readDenied = Schema.decodeUnknownOption(Denied);
/** What the harness and context-manager leave in place of an answer too big to keep. */
const Capped = Schema.Union([
  Schema.Struct({ result_capped: Schema.Json }),
  Schema.Struct({ context_capped: Schema.Json }),
  Schema.Struct({ context_reference: Schema.Json }),
]);
const readCapped = Schema.decodeUnknownOption(Capped);
const readFailure = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
);
/** A typed failure of one of this repository's workers, as it travels inside an error's text. */
const Typed = Schema.fromJsonString(
  Schema.Struct({
    failure: Schema.Struct({
      _tag: Schema.String,
      message: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
    }),
  })
);
const readTyped = Schema.decodeUnknownOption(Typed);

/** An error's text for a person: what a typed failure says of itself, without how it travelled. */
const inWords = (text: string): string => {
  const at = text.indexOf("{");
  const typed = at === -1 ? Option.none() : readTyped(text.slice(at));
  if (Option.isNone(typed)) {
    return text;
  }
  const { _tag, message, reason } = typed.value.failure;
  return message ?? (reason === undefined ? _tag : `${_tag} (${reason})`);
};

const Card = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      header: Schema.String,
      options: Schema.Array(Schema.Struct({ label: Schema.String })),
    })
  ),
});
const readCard = Schema.decodeUnknownOption(Card);

const failure = (message: string): Result => ({
  failed: true,
  message,
  value: { failed: true, message },
});

const resultOf = (message: Message): Result => {
  const details = message.details ?? null;
  const denied = readDenied(details);
  if (Option.isSome(denied)) {
    const reason = denied.value.reason ?? "";
    return failure(
      reason === "" ? "It was not allowed." : `It was not allowed: ${reason}`
    );
  }
  if (Option.isSome(readCapped(details))) {
    return failure(
      "Its answer was too big to pass on. Ask the function for less: fewer items or fewer fields."
    );
  }
  if (message.is_error === true) {
    const said = readFailure(details);
    return failure(
      Option.isSome(said) ? inWords(said.value.error.message) : textOf(message)
    );
  }
  return { failed: false, value: details };
};

/**
 * The answer to a card: the harness hands it back as the next message, `<header>: <option>`.
 * A person may type words of their own instead, which count as the answer too.
 */
const answerTo = (
  card: Message,
  after: readonly Message[]
): Result | undefined => {
  const read = readCard(card.details ?? null);
  const header = Option.isSome(read) ? read.value.questions[0]?.header : "";
  const start = `${header ?? ""}: `;
  const said = after.find(
    (message) => message.role === "user" && textOf(message).startsWith(start)
  );
  if (said === undefined) {
    return undefined;
  }
  const answer = textOf(said).slice(start.length).trim();
  return answer === "(skipped)"
    ? failure("The question was skipped.")
    : { failed: false, value: { answer } };
};

export interface Read {
  readonly results: ReadonlyMap<string, Result>;
  /** The run asked something and nobody answered yet: it waits, and makes no other call. */
  readonly waiting: boolean;
}

/** `messages` in order. A call whose answer is not there yet is simply not among the results. */
export const readRun = (messages: readonly Message[]): Read => {
  const results = new Map<string, Result>();
  let waiting = false;
  for (const [index, message] of messages.entries()) {
    const id = message.function_call_id;
    if (message.role === "function_result" && id !== undefined) {
      const result = resultOf(message);
      if (message.function_id === ASK && !result.failed) {
        const answer = answerTo(message, messages.slice(index + 1));
        waiting = answer === undefined;
        if (answer !== undefined) {
          results.set(id, answer);
        }
      } else {
        results.set(id, result);
      }
    }
  }
  return { results, waiting };
};
