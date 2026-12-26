// How a chat's record is read: session-manager's messages, in which the harness writes each call of
// the agent before it makes it, and the answer once it has one. What cannot be read for certain is
// said as that, since an answer that is overlooked would leave a call open.
import { Option, Predicate, Schema } from "effect";
import type { CallFailed } from "iii-effect/contract";

import { NotPut } from "./contracts.ts";
import type { tailOfMessages } from "./stock.ts";

export const unknownForm = () =>
  new NotPut({
    explanation:
      "iii's session-manager keeps the chat in a form this version of outgoing does not know, so nothing was handed on. outgoing needs an update.",
    reason: "unavailable",
  });

/** A failed read of the chat. Its own words stay out: they can name a path. */
export const chatFailed = (failed: CallFailed) => {
  if (failed.code === "invalid_output") {
    return unknownForm();
  }
  return new NotPut({
    explanation:
      failed.code === "function_not_found"
        ? "iii's session-manager is not running on this engine."
        : "iii's session-manager did not answer. Try again later.",
    reason: "unavailable",
  });
};

type Entry = (typeof tailOfMessages.output.Type)["messages"][number];

const isCall = Schema.is(
  Schema.Struct({ type: Schema.Literal("function_call") })
);
const CallForm = Schema.Struct({
  arguments: Schema.Record(Schema.String, Schema.Json),
  function_id: Schema.String,
  id: Schema.NonEmptyString,
});
export type Call = typeof CallForm.Type;
const readCall = Schema.decodeUnknownOption(CallForm);

/** What an entry of the record is, as far as calls go. */
export type Step =
  | {
      readonly at: number;
      readonly calls: readonly Call[];
      readonly is: "calls";
    }
  | {
      readonly at: number;
      readonly entry: string;
      readonly is: "answer";
      /** The function the harness says it called. Undefined when the record does not say. */
      readonly of: string | undefined;
      readonly to: string;
    }
  | { readonly is: "other" }
  | { readonly is: "unknown" };

const UNKNOWN: Step = { is: "unknown" };

export const stepOf = ({ entry_id: entry, message }: Entry): Step => {
  if (message?.role === "assistant") {
    const blocks = (message.content ?? []).filter(isCall);
    const calls = blocks.flatMap((block) => Option.toArray(readCall(block)));
    return calls.length === blocks.length
      ? { at: message.timestamp, calls, is: "calls" }
      : UNKNOWN;
  }
  if (message?.role === "function_result") {
    const to = message.function_call_id ?? "";
    return to === ""
      ? UNKNOWN
      : {
          at: message.timestamp,
          entry,
          is: "answer",
          of: message.function_id,
          to,
        };
  }
  // Anybody else could be an answer this version does not know as one.
  return message?.role === "user" || message?.role === "custom"
    ? { is: "other" }
    : UNKNOWN;
};

/**
 * Whether a call is of `id`. The harness gives a model one tool that names the function beside its
 * payload, or each function as a tool of its own, whose name has `__` for `::`.
 */
export const isOf = (made: Call, id: string): boolean => {
  const { function: wrapped } = made.arguments;
  const named = Predicate.isString(wrapped) ? wrapped : made.function_id;
  return named === id || named === id.replaceAll("::", "__");
};

const readText = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Json)])
  )
);
const isFields = Schema.is(Schema.Record(Schema.String, Schema.Json));

/**
 * A value with every text in it that stands for a value read as that. The record has what the
 * model wrote, and the harness reads such text before it makes the call.
 */
const repaired = (value: Schema.Json): Schema.Json => {
  if (Predicate.isString(value)) {
    return Option.match(readText(value), {
      onNone: () => value,
      onSome: (read) => (Predicate.isString(read) ? read : repaired(read)),
    });
  }
  return isFields(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, held]) => [name, repaired(held)])
      )
    : value;
};

/** What a call was made with: its payload, or the fields a model wrote beside the name. */
export const givenTo = (made: Call): readonly Schema.Json[] => {
  const given = repaired(made.arguments);
  return isFields(given) && given.payload !== undefined
    ? [given.payload, given]
    : [given];
};
