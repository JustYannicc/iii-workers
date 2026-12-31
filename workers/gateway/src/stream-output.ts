import { Schema } from "effect";

// Count incremental output only. Final events can repeat the full answer.
const text = Schema.optionalKey(Schema.NullOr(Schema.String));
const block = Schema.Struct({ text, partial_json: text, thinking: text });
/** One piece of a step in Gemini's Interactions stream. A thought's text is one level deeper. */
const isStep = Schema.is(
  Schema.Struct({
    type: text,
    text,
    arguments: text,
    data: text,
    content: Schema.optionalKey(Schema.Struct({ text })),
  })
);
const chat = Schema.Struct({
  content: text,
  refusal: text,
  reasoning_content: text,
  tool_calls: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        function: Schema.optionalKey(Schema.Struct({ arguments: text })),
      })
    )
  ),
});
const inline = Schema.optionalKey(Schema.Struct({ data: text }));
const isPart = Schema.is(
  Schema.Struct({
    text,
    thought: Schema.optionalKey(Schema.Boolean),
    inlineData: inline,
    inline_data: inline,
  })
);
const isCandidate = Schema.is(
  Schema.Struct({
    content: Schema.Struct({ parts: Schema.Array(Schema.Unknown) }),
  })
);
export const Delta = Schema.Struct({
  delta: Schema.optionalKey(Schema.Union([Schema.String, block])),
  partial_image_b64: text,
  choices: Schema.optionalKey(
    Schema.Array(Schema.Struct({ delta: Schema.optionalKey(chat) }))
  ),
  candidates: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});
const bytes = (value?: string | null) => Buffer.byteLength(value ?? "");

export interface StreamReading {
  readonly streamedOutput: number;
  readonly reportedReasoning: number;
}

export const streamedOutput = () => {
  let ordinary = 0;
  let thinking = 0;
  let media = 0;
  const gemini = (value: typeof Delta.Type) => {
    for (const candidate of value.candidates ?? []) {
      if (!isCandidate(candidate)) {
        continue;
      }
      for (const item of candidate.content.parts) {
        if (!isPart(item)) {
          continue;
        }
        if (item.thought === true) {
          thinking += bytes(item.text);
        } else {
          ordinary += bytes(item.text);
        }
        media += bytes(item.inlineData?.data ?? item.inline_data?.data);
      }
    }
  };
  const other = (value: typeof Delta.Type) => {
    for (const { delta } of value.choices ?? []) {
      ordinary += bytes(delta?.content) + bytes(delta?.refusal);
      thinking += bytes(delta?.reasoning_content);
      for (const call of delta?.tool_calls ?? []) {
        ordinary += bytes(call.function?.arguments);
      }
    }
    gemini(value);
  };
  return {
    add(event: string, value: typeof Delta.Type) {
      const { delta } = value;
      const size = Schema.is(Schema.String)(delta) ? bytes(delta) : 0;
      switch (event) {
        case "response.output_text.delta":
        case "response.refusal.delta":
        case "response.function_call_arguments.delta":
        case "response.custom_tool_call_input.delta": {
          ordinary += size;
          break;
        }
        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta": {
          thinking += size;
          break;
        }
        case "response.audio.delta":
        case "response.output_audio.delta": {
          media += size;
          break;
        }
        case "response.image_generation_call.partial_image": {
          media += bytes(value.partial_image_b64);
          break;
        }
        case "content_block_delta": {
          if (Schema.is(block)(delta)) {
            ordinary += bytes(delta.text) + bytes(delta.partial_json);
            thinking += bytes(delta.thinking);
          }
          break;
        }
        case "step.delta": {
          if (isStep(delta)) {
            ordinary += bytes(delta.text) + bytes(delta.arguments);
            thinking += bytes(delta.content?.text);
            media += bytes(delta.data);
          }
          break;
        }
        default: {
          other(value);
        }
      }
    },
    count(output: number | undefined, reasoning: number): StreamReading {
      // Reported reasoning is part of output. Settle it against the request
      // budget separately, without dropping a larger measured amount.
      const reported = Math.max(0, (output ?? 0) - reasoning);
      return {
        streamedOutput:
          (reported > 0 ? reported : ordinary) +
          (reasoning > 0 ? 0 : thinking) +
          media,
        reportedReasoning: reasoning,
      };
    },
  };
};
