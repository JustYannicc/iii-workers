import { Schema } from "effect";

// Count visible deltas without retaining their contents. Final events can
// repeat the whole answer, so only incremental text and tool arguments count.
const text = Schema.optionalKey(Schema.NullOr(Schema.String));
const block = Schema.Struct({ text, partial_json: text });
const chat = Schema.Struct({
  content: text,
  refusal: text,
  tool_calls: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        function: Schema.optionalKey(Schema.Struct({ arguments: text })),
      })
    )
  ),
});
const part = Schema.Struct({
  text,
  thought: Schema.optionalKey(Schema.Boolean),
});
const content = Schema.Struct({ parts: Schema.Array(part) });
export const Delta = Schema.Struct({
  delta: Schema.optionalKey(Schema.Union([Schema.String, block])),
  choices: Schema.optionalKey(
    Schema.Array(Schema.Struct({ delta: Schema.optionalKey(chat) }))
  ),
  candidates: Schema.optionalKey(
    Schema.Array(Schema.Struct({ content: Schema.optionalKey(content) }))
  ),
});

const bytes = (value?: string | null) => Buffer.byteLength(value ?? "");
const chatBytes = (delta?: typeof chat.Type) => {
  let total = bytes(delta?.content) + bytes(delta?.refusal);
  for (const call of delta?.tool_calls ?? []) {
    total += bytes(call.function?.arguments);
  }
  return total;
};

export const deltaBytes = (event: string, value: typeof Delta.Type) => {
  const { delta, choices = [], candidates = [] } = value;
  switch (event) {
    case "response.output_text.delta":
    case "response.refusal.delta":
    case "response.function_call_arguments.delta":
    case "response.custom_tool_call_input.delta": {
      return Schema.is(Schema.String)(delta) ? bytes(delta) : 0;
    }
    case "content_block_delta": {
      return Schema.is(block)(delta)
        ? bytes(delta.text) + bytes(delta.partial_json)
        : 0;
    }
    default: {
      let total = 0;
      for (const choice of choices) {
        total += chatBytes(choice.delta);
      }
      for (const candidate of candidates) {
        for (const item of candidate.content?.parts ?? []) {
          if (item.thought !== true) {
            total += bytes(item.text);
          }
        }
      }
      return total;
    }
  }
};
