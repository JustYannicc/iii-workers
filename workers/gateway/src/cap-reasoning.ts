import { Schema } from "effect";

// CLIProxyAPI's ConvertLevelToBudget. Automatic thinking sets no fixed budget.
const levels = new Map([
  ["minimal", 512],
  ["low", 1024],
  ["medium", 8192],
  ["high", 24_576],
  ["xhigh", 32_768],
  ["max", 128_000],
]);
const effort = (value?: string) =>
  levels.get(value?.trim().toLowerCase() ?? "") ?? 0;
const level = Schema.optionalKey(Schema.String);
const budget = Schema.optionalKey(Schema.Int);
const thinking = Schema.Struct({
  thinkingBudget: budget,
  thinking_budget: budget,
  thinkingLevel: level,
  thinking_level: level,
});
const generation = Schema.Struct({
  ...thinking.fields,
  thinkingConfig: Schema.optionalKey(thinking),
  thinking_config: Schema.optionalKey(thinking),
});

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

export const Reasoning = Schema.Struct({
  ...reasoningFields,
  generationConfig: Schema.optionalKey(generation),
  generation_config: Schema.optionalKey(generation),
});

const gemini = (value?: typeof generation.Type) =>
  [value, value?.thinkingConfig, value?.thinking_config].flatMap((config) => [
    config?.thinkingBudget ?? 0,
    config?.thinking_budget ?? 0,
    effort(config?.thinkingLevel),
    effort(config?.thinking_level),
  ]);

export const reasoningBudget = (body: typeof Reasoning.Type | undefined) => {
  if (body === undefined) {
    return 0;
  }
  const disabled = body.thinking?.type === "disabled";
  return Math.max(
    0,
    body.max_reasoning_tokens ?? 0,
    body.reasoning?.max_reasoning_tokens ?? 0,
    body.reasoning?.max_tokens ?? 0,
    effort(body.reasoning?.effort),
    effort(body.reasoning_effort),
    disabled ? 0 : (body.thinking?.budget_tokens ?? 0),
    disabled ? 0 : effort(body.output_config?.effort),
    ...gemini(body.generationConfig),
    ...gemini(body.generation_config)
  );
};
