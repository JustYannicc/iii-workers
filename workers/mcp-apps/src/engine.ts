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
 * iii's approval-gate hook, called by the door as the agent harness calls it before an agent's
 * call: the input is the harness's pre_call `HookInput` (approval-gate's `src/types.rs`), with the
 * door's own session and call ids. It answers `continue`, `deny` with a reason, or `hold`, after
 * writing the held call to its pending list.
 */
export const approvalGate = defineFunction({
  description: "approval-gate's pre-call hook.",
  id: "approval::gate",
  input: Schema.Struct({
    call: Schema.Struct({
      arguments: Schema.Json,
      function_id: Schema.String,
      id: Schema.String,
      implicit_namespace: Schema.String,
      namespace: Schema.String,
    }),
    depth: Schema.Int,
    point: Schema.Literal("pre_call"),
    session_id: Schema.String,
    turn_id: Schema.String,
  }),
  output: Schema.Struct({
    decision: Schema.Literals(["continue", "deny", "hold"]),
    reason: Schema.optionalKey(Schema.String),
  }),
});

/** approval-gate's decision on a held call; the door denies its own held call it stopped waiting for. */
export const approvalResolve = defineFunction({
  description: "approval-gate's decision on a held call.",
  id: "approval::resolve",
  input: Schema.Struct({
    decision: Schema.Literal("deny"),
    function_call_id: Schema.String,
    reason: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({ resolved: Schema.Boolean }),
});
