// The functions of iii's own workers a run goes through, as far as this worker reads them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { MessageSchema } from "./transcript.ts";

/** The provider id and the model a run's conversation names: this worker, behind llm-router. */
export const PROVIDER = "apps";
export const MODEL = "automation";

export const harnessSend = defineFunction({
  description: "Starts a turn of a conversation; the same key starts it once.",
  id: "harness::send",
  input: Schema.Struct({
    idempotency_key: Schema.String,
    message: Schema.String,
    model: Schema.Literal(MODEL),
    options: Schema.Struct({
      functions: Schema.Struct({
        allow: Schema.Array(Schema.String),
        deny: Schema.Array(Schema.String),
      }),
      max_turns: Schema.Int,
      system_prompt: Schema.String,
      system_prompt_strategy: Schema.Literal("override"),
    }),
    provider: Schema.Literal(PROVIDER),
    session: Schema.Struct({
      kind: Schema.Literal("automation"),
      metadata: Schema.Struct({
        started_by: Schema.Struct({ id: Schema.String, name: Schema.String }),
      }),
      title: Schema.String,
    }),
    session_id: Schema.String,
  }),
  output: Schema.Struct({ accepted: Schema.Boolean }),
});

export const harnessStatus = defineFunction({
  description: "Where a conversation stands.",
  id: "harness::status",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({
    open_asks: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    result_error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    status: Schema.String,
  }),
});

export const harnessRetry = defineFunction({
  description: "Runs a conversation's failed last turn again.",
  id: "harness::retry",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({ turn_id: Schema.String }),
});

export const sessionMessages = defineFunction({
  description: "A conversation's messages, oldest first.",
  id: "session::messages",
  input: Schema.Struct({
    cursor: Schema.optionalKey(Schema.String),
    include_image_data: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    messages: Schema.Array(Schema.Struct({ message: MessageSchema })),
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});
