// A run's results, read back from the messages the harness hands its model: each call the run made,
// with what it answered. The harness keeps them on disk, so this is all a run needs to go on.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { GO_ON } from "./harness.ts";
import type { Message } from "./message.ts";
import { ASK } from "./next.ts";
import type { Result } from "./next.ts";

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
/** What one of them says of a crash or a refused input, as it travels the same way. */
const readOwn = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({ message: Schema.String }),
      "iii-effect": Schema.Int,
    })
  )
);

/** How an error's text says which function it came through; the step's title says that already. */
const TRAVELLED = /^(?:[\w-]+(?:::[\w-]+)+: )?remote error \([\w/.-]+\): /u;

/** An error's text for a person: what a typed failure says of itself, without how it travelled. */
const inWords = (text: string): string => {
  const at = text.indexOf("{");
  const travelled = at === -1 ? "" : text.slice(at);
  const own = readOwn(travelled);
  if (Option.isSome(own)) {
    return own.value.error.message;
  }
  const typed = readTyped(travelled);
  if (Option.isNone(typed)) {
    const plain = text.replace(TRAVELLED, "").trim();
    return plain === "" ? text : plain;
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
  // A function may answer something of its own with that status: only a failure is a refusal.
  if (message.is_error === true && Option.isSome(denied)) {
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

/** How the harness begins its notice that a card was closed without an answer. */
const DISMISSED = "I dismissed your question card";

/**
 * The answer to a card: the person's next message. The card itself writes `<header>: <option>`; one
 * typed in the chat instead closes the card just as well, and counts as it is.
 */
const answerTo = (
  card: Message,
  after: readonly Message[]
): Result | undefined => {
  const said = after.find(
    (message) =>
      message.role === "user" &&
      message.byHarness !== true &&
      textOf(message) !== GO_ON
  );
  if (said === undefined) {
    return undefined;
  }
  const read = readCard(card.details ?? null);
  const header = Option.isSome(read) ? read.value.questions[0]?.header : "";
  const start = `${header ?? ""}: `;
  const text = textOf(said);
  const answer = (
    text.startsWith(start) ? text.slice(start.length) : text
  ).trim();
  return answer === "(skipped)" || text.startsWith(DISMISSED)
    ? failure("You closed the question without an answer.")
    : { failed: false, value: { answer } };
};

/** The harness asks for the next message once every call of the last one is settled. */
const LOST = failure(
  "It may have run, but its answer was lost, so it was not made again. Look whether it happened."
);

export interface Read {
  readonly results: ReadonlyMap<string, Result>;
  /**
   * `waiting`: a question is open. `closed`: one is, and the harness no longer shows it, so no
   * answer will come.
   */
  readonly question: "closed" | "none" | "waiting";
  /**
   * The call under way: of the last message that made one, with no answer yet. An earlier one without
   * an answer is lost, and the run went on past it.
   */
  readonly open: ReadonlySet<string>;
  /** Whether that call is still being made: nothing has told the run to go on since. */
  readonly isCalling: boolean;
}

const callsIn = (message: Message): readonly string[] =>
  message.role === "assistant"
    ? message.content.flatMap(({ id, type }) =>
        type === "function_call" && id !== undefined ? [id] : []
      )
    : [];

/** `messages` in order, as they are when the harness asks for the next one. */
export const readRun = (messages: readonly Message[]): Read => {
  const calls = messages.flatMap((message) => {
    const ids = callsIn(message);
    return ids.length === 0 ? [] : [ids];
  });
  const results = new Map<string, Result>(calls.flat().map((id) => [id, LOST]));
  const open = new Set(calls.at(-1));
  let question: Read["question"] = "none";
  for (const [index, message] of messages.entries()) {
    const id = message.function_call_id;
    if (message.role === "function_result" && id !== undefined) {
      open.delete(id);
      const result = resultOf(message);
      const after = messages.slice(index + 1);
      if (message.function_id === ASK && !result.failed) {
        const answer = answerTo(message, after);
        if (answer === undefined) {
          question = after.some((later) => textOf(later) === GO_ON)
            ? "closed"
            : "waiting";
        } else {
          results.set(id, answer);
        }
      } else {
        results.set(id, result);
      }
    }
  }
  const lastCall = messages.findLastIndex(
    (message) => callsIn(message).length > 0
  );
  const isCalling =
    open.size > 0 &&
    !messages.slice(lastCall + 1).some((later) => textOf(later) === GO_ON);
  return { isCalling, open, question, results };
};
