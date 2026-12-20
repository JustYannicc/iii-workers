import { Option, Schema } from "effect";

import { requestFields } from "./cap-json.ts";
import { reasoningBudget, reasoningFields } from "./cap-reasoning.ts";
import type { ReasoningBound } from "./cap-reasoning.ts";

export interface UsageBound extends ReasoningBound {
  streamedOutput?: number;
  reportedReasoning?: number;
  catalogueModel?: string;
  input?: number;
  model?: string;
  candidates?: number;
}

const count = Schema.Int.check(Schema.isGreaterThan(0));
const config = Schema.Struct({
  candidateCount: Schema.optionalKey(count),
  candidate_count: Schema.optionalKey(count),
});
const modelName = Schema.is(Schema.NonEmptyString);
const parse = Schema.decodeUnknownOption(
  Schema.Struct({
    n: Schema.optionalKey(count),
    ...config.fields,
    generationConfig: Schema.optionalKey(config),
    generation_config: Schema.optionalKey(config),
  })
);
const text = Schema.String.check(
  Schema.makeFilter((value) => !/(?:https?:|data:|file:|www\.)/iu.test(value))
);
const message = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "system", "developer"]),
  content: text,
});
const messages = Schema.Array(message);
const plain = Schema.decodeUnknownOption(
  Schema.Struct({
    model: Schema.String,
    input: Schema.optionalKey(Schema.Union([text, messages])),
    messages: Schema.optionalKey(messages),
    instructions: Schema.optionalKey(text),
    system: Schema.optionalKey(text),
    stream: Schema.optionalKey(Schema.Boolean),
    temperature: Schema.optionalKey(Schema.Finite),
    n: Schema.optionalKey(count),
    candidateCount: Schema.optionalKey(count),
    ...reasoningFields,
    max_tokens: Schema.optionalKey(Schema.Int),
    max_completion_tokens: Schema.optionalKey(Schema.Int),
    max_output_tokens: Schema.optionalKey(Schema.Int),
  }),
  { onExcessProperty: "error" }
);

const candidates = (value: typeof config.Type | undefined) =>
  Math.max(value?.candidateCount ?? 1, value?.candidate_count ?? 1);

export const requestBound = (bytes: Buffer): UsageBound | "duplicate" => {
  const value = requestFields(bytes);
  if (value === undefined) {
    return {};
  }
  if (value === "duplicate") {
    return "duplicate";
  }
  const bound: UsageBound = reasoningBudget(value);
  if (modelName(value.model)) {
    bound.model = value.model;
  }
  const body = Option.getOrUndefined(parse(value));
  if (body !== undefined) {
    bound.candidates = Math.max(
      body.n ?? 1,
      candidates(body),
      candidates(body.generationConfig),
      candidates(body.generation_config)
    );
  }
  const known = Option.getOrUndefined(plain(value));
  if (known?.messages !== undefined || known?.input !== undefined) {
    bound.input = bytes.length;
  }
  return bound;
};
