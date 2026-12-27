// A message of a harness conversation, as far as a run reads it.
import * as Schema from "effect/Schema";

const Block = Schema.Struct({
  /** Of a call: the function it names, with its payload. */
  arguments: Schema.optionalKey(Schema.Json),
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
  /** Of an answer: whose model gave it. */
  provider: Schema.optionalKey(Schema.String),
  role: Schema.String,
});
export type Message = typeof MessageSchema.Type & {
  /** The harness wrote it itself, whoever it speaks as. */
  readonly byHarness?: boolean;
};
