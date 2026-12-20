import { Option, Schema } from "effect";

import {
  Reasoning,
  reasoningBudget,
  reasoningFields,
} from "./cap-reasoning.ts";

export interface UsageBound {
  reasoning?: number;
  streamedOutput?: number;
  input?: number;
  model?: string;
  candidates?: number;
}

const count = Schema.Int.check(Schema.isGreaterThan(0));
const config = Schema.Struct({
  candidateCount: Schema.optionalKey(count),
  candidate_count: Schema.optionalKey(count),
});
const readReasoning = Schema.decodeUnknownOption(Reasoning);
const parse = Schema.decodeUnknownOption(
  Schema.Struct({
    model: Schema.optionalKey(Schema.NonEmptyString),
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

// In valid JSON each colon outside strings starts one member. Compare with
// the decoded keys (including escaped names) only in objects we inspect.
const fields = Schema.Record(Schema.String, Schema.Unknown);
const isObject = Schema.is(fields);
const repeated = (json: string, value: typeof fields.Type) => {
  const groups = [value.generationConfig, value.generation_config].filter(
    isObject
  );
  let names = Object.keys(value).length;
  for (const group of groups) {
    names += Object.keys(group).length;
  }
  let depth = 0;
  let quoted = false;
  let start = 0;
  let generation = false;
  let members = 0;
  for (let index = 0; index < json.length; index += 1) {
    const ch = json[index];
    if (quoted && ch === "\\") {
      index += 1;
    } else if (ch === '"') {
      if (!quoted && depth === 1) {
        start = index;
      }
      quoted = !quoted;
    } else if (!quoted) {
      if (ch === "{" || ch === "[") {
        depth += 1;
      } else if (ch === "}" || ch === "]") {
        depth -= 1;
      } else if (ch === ":" && depth === 1) {
        members += 1;
        if (groups.length > 0) {
          const name: unknown = JSON.parse(json.slice(start, index));
          generation =
            name === "generationConfig" || name === "generation_config";
        }
      } else if (ch === ":" && depth === 2 && generation) {
        members += 1;
      }
    }
  }
  return members > names;
};

const jsonValue = Schema.decodeUnknownOption(Schema.fromJsonString(fields));
const candidates = (value: typeof config.Type | undefined) =>
  Math.max(value?.candidateCount ?? 1, value?.candidate_count ?? 1);

export const requestBound = (bytes: Buffer): UsageBound | "duplicate" => {
  const json = bytes.toString("utf-8");
  const value = Option.getOrUndefined(jsonValue(json));
  if (value === undefined) {
    return {};
  }
  if (repeated(json, value)) {
    return "duplicate";
  }
  const body = Option.getOrUndefined(parse(value));
  if (body === undefined) {
    return {};
  }
  const bound: UsageBound = {
    candidates: Math.max(
      body.n ?? 1,
      candidates(body),
      candidates(body.generationConfig),
      candidates(body.generation_config)
    ),
  };
  if (body.model !== undefined) {
    bound.model = body.model;
  }
  const reasoning = reasoningBudget(
    Option.getOrUndefined(readReasoning(value))
  );
  if (reasoning > 0) {
    bound.reasoning = reasoning;
  }
  const known = Option.getOrUndefined(plain(value));
  if (known?.messages !== undefined || known?.input !== undefined) {
    bound.input = bytes.length;
  }
  return bound;
};
