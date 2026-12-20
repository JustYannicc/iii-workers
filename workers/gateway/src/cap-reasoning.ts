import { Schema } from "effect";

import { isObject } from "./cap-json.ts";
import type { RequestFields } from "./cap-json.ts";

// CLIProxyAPI's ConvertLevelToBudget. Automatic thinking sets no fixed budget.
const levels = new Map([
  ["none", 0],
  ["auto", 0],
  ["minimal", 512],
  ["low", 1024],
  ["medium", 8192],
  ["high", 24_576],
  ["xhigh", 32_768],
  ["max", 128_000],
]);
const level = Schema.optionalKey(Schema.String);
const budget = Schema.optionalKey(Schema.Int);
export const reasoningFields = {
  reasoning_effort: level,
  max_reasoning_tokens: budget,
  reasoning: Schema.optionalKey(
    Schema.Struct({
      effort: level,
      max_tokens: budget,
      max_reasoning_tokens: budget,
    })
  ),
  thinking: Schema.optionalKey(
    Schema.Struct({
      type: level,
      budget_tokens: budget,
    })
  ),
  output_config: Schema.optionalKey(Schema.Struct({ effort: level })),
};

const integer = Schema.is(Schema.Int);
const string = Schema.is(Schema.String);
const thinkingType = Schema.is(
  Schema.Literals(["enabled", "adaptive", "disabled"])
);

export interface ReasoningBound {
  reasoning?: number;
  unreadableReasoning?: true;
}

// A malformed hint cannot erase a valid sibling. Carry both the largest
// readable budget and whether the model's output bound must also be applied.
export const reasoningBudget = (body: RequestFields) => {
  let maximum = 0;
  let unreadable = false;
  const group = (source: RequestFields, key: string) => {
    const value = source[key];
    if (value === undefined) {
      return;
    }
    if (!isObject(value)) {
      unreadable = true;
      return;
    }
    return value;
  };
  const numbers = (source: RequestFields, ...keys: string[]) => {
    for (const key of keys) {
      const value = source[key];
      if (value === undefined) {
        continue;
      }
      const auto =
        key === "budget_tokens" ||
        key === "thinkingBudget" ||
        key === "thinking_budget";
      if (integer(value) && value >= (auto ? -1 : 0)) {
        maximum = Math.max(maximum, value);
      } else {
        unreadable = true;
      }
    }
  };
  const efforts = (source: RequestFields, ...keys: string[]) => {
    for (const key of keys) {
      const value = source[key];
      if (value === undefined) {
        continue;
      }
      const tokens = string(value)
        ? levels.get(value.trim().toLowerCase())
        : undefined;
      if (tokens === undefined) {
        unreadable = true;
      } else {
        maximum = Math.max(maximum, tokens);
      }
    }
  };
  const gemini = (config: RequestFields) => {
    numbers(config, "thinkingBudget", "thinking_budget");
    efforts(config, "thinkingLevel", "thinking_level");
  };
  numbers(body, "max_reasoning_tokens");
  efforts(body, "reasoning_effort");
  const reasoning = group(body, "reasoning");
  if (reasoning) {
    numbers(reasoning, "max_tokens", "max_reasoning_tokens");
    efforts(reasoning, "effort");
  }
  const thinking = group(body, "thinking");
  if (thinking?.type !== undefined && !thinkingType(thinking.type)) {
    unreadable = true;
  }
  const output = group(body, "output_config");
  if (thinking?.type !== "disabled") {
    if (thinking) {
      numbers(thinking, "budget_tokens");
    }
    if (output) {
      efforts(output, "effort");
    }
  }
  for (const name of ["generationConfig", "generation_config"]) {
    const config = group(body, name);
    if (!config) {
      continue;
    }
    gemini(config);
    for (const key of ["thinkingConfig", "thinking_config"]) {
      const nested = group(config, key);
      if (nested) {
        gemini(nested);
      }
    }
  }
  const result: ReasoningBound = {};
  if (maximum > 0) {
    result.reasoning = maximum;
  }
  if (unreadable) {
    result.unreadableReasoning = true;
  }
  return result;
};

// CLIProxyAPI takes the last parenthesized suffix. Apply this only after
// matching the original model ID, including the suffix, against the key.
const suffixTokens = (suffix: string) => {
  if (suffix === "-1") {
    return 0;
  }
  return /^\+?\d+$/u.test(suffix) ? Number(suffix) : levels.get(suffix);
};
export const applyModelSuffix = (model: string, bound: ReasoningBound) => {
  const open = model.lastIndexOf("(");
  if (open === -1 || !model.endsWith(")")) {
    return model;
  }
  const suffix = model.slice(open + 1, -1).toLowerCase();
  const tokens = suffixTokens(suffix);
  if (tokens === undefined || !Number.isSafeInteger(tokens)) {
    bound.unreadableReasoning = true;
  } else {
    bound.reasoning = Math.max(bound.reasoning ?? 0, tokens);
  }
  return model.slice(0, open);
};
