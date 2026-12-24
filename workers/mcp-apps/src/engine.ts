// The engine's function listing as the door reads it, and calls to functions it has no contract
// for. Only the fields the door uses are decoded; the rest of each entry is ignored.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Listed = Schema.Struct({
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  function_id: Schema.String,
  metadata: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
  ),
  private: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});
export type ListedFunction = typeof Listed.Type;

export const functionsList = defineFunction({
  description: "The engine's functions, filtered by worker.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.Boolean,
    worker: Schema.String,
  }),
  output: Schema.Struct({ functions: Schema.Array(Listed) }),
});

const Info = Schema.Struct({
  function_id: Schema.String,
  request_schema: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  response_schema: Schema.optionalKey(Schema.NullOr(Schema.Json)),
});
export type FunctionInfo = typeof Info.Type;

/** Up to `INFO_BATCH` functions' schemas in one call; an id it cannot show comes back without them. */
export const functionsInfo = defineFunction({
  description: "Functions' schemas, several at once.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ functions: Schema.Array(Info) }),
});
export const INFO_BATCH = 32;

/**
 * A function the door offers, called with what the MCP host sent: its own decoding answers. Any
 * typed failure it declares comes back as it travelled, `{ _tag, …fields }`.
 */
export const anyFunction = (id: string) =>
  defineFunction({
    description: id,
    error: Schema.Unknown,
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

/** A view as a worker's `ui_read` function hands it out. Extra `_meta` fields pass on as sent. */
export const viewRead = (id: string) =>
  defineFunction({
    description: id,
    id,
    input: Schema.Struct({ uri: Schema.String }),
    output: Schema.Struct({
      _meta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      mimeType: Schema.optionalKey(Schema.String),
      text: Schema.String,
      uri: Schema.String,
    }),
  });

/**
 * approval-gate's probe: what `approval::gate` would decide for a call, without deciding it and
 * without writing a pending record (approval-gate's `functions/evaluate.rs`). The door reads only
 * the verdict, `allow`, `deny` or `needs_approval`; its reason is never decoded. `exact` says that
 * the call runs with these very arguments: only then does an allow of a policy that judges them
 * count. A gate that does not know the field ignores it.
 */
export const approvalEvaluate = defineFunction({
  description: "approval-gate's probe of a call, which writes nothing.",
  id: "approval::evaluate",
  input: Schema.Struct({
    arguments: Schema.Json,
    exact: Schema.Literal(true),
    function_id: Schema.String,
    implicit_namespace: Schema.String,
    namespace: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({ verdict: Schema.String }),
});
