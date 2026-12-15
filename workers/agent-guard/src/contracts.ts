// What the guard offers: the hook the agent harness calls before every function an agent asks
// for, and its status.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** The part of the harness's pre-call hook input the guard reads. Never a call's arguments. */
export const PreCallInput = Schema.Struct({
  call: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  session_id: Schema.optionalKey(Schema.String),
  agent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const preCall = defineFunction({
  description:
    "The agent harness's pre-call hook: denies a call to a function on the guard's list, for every agent session. Run by the harness; not for agents.",
  id: "agent-guard::pre-call",
  input: PreCallInput,
  output: Schema.Struct({
    decision: Schema.Literals(["continue", "deny"]),
    reason: Schema.optionalKey(Schema.String),
  }),
  // Not private: the engine refuses a private function as an observer's target, and the harness
  // reaches the hook through its observer. Calling it directly decides nothing for anyone.
  readOnly: true,
});

export const status = defineFunction({
  description:
    "Whether the guard's hook is registered with the agent harness, and the functions it denies to agents.",
  id: "agent-guard::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    /** As the engine reports it: one active observer of the pre-call hook targets this worker. */
    hooked: Schema.Boolean,
    /** How many active observers of the hook target `agent-guard::pre-call`. One is right. */
    observers: Schema.Int,
    deny: Schema.Array(Schema.String),
    /** Globs of functions open to agents only when marked read-only (an MCP server's mark). */
    readOnlyOnly: Schema.Array(Schema.String),
  }),
  readOnly: true,
});
