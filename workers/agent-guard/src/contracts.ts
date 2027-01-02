// What the guard offers: the hook the agent harness calls before every function an agent asks
// for, its status, and what a person needs to decide which functions agents may use.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { ServerNotHeld } from "./server-not-held.ts";

export { ServerNotHeld } from "./server-not-held.ts";

/**
 * The part of the harness's pre-call hook input the guard reads. Of a call's arguments, only a
 * `session_id` and an `attachment_id`, for keeping a session's reads to that session; taken as
 * any JSON, so no call's arguments can fail the hook's input.
 */
export const PreCallInput = Schema.Struct({
  call: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    implicit_namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    arguments: Schema.optionalKey(Schema.Json),
  }),
  session_id: Schema.optionalKey(Schema.String),
  agent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * Which harness the chat runs in, and whether the chat and this turn go back to a person
   * (`{ chat, turn }`). Taken from the harness's own call, as any JSON: what it doesn't say plainly
   * is no (src/person-chats.ts).
   */
  harness: Schema.optionalKey(Schema.Json),
  by_person: Schema.optionalKey(Schema.Json),
  /**
   * There when the harness asks a second time, as a call that was held for the person really runs. The
   * same rules decide, with what holds then; only a limit doesn't count the call again.
   */
  resume_after: Schema.optionalKey(Schema.Json),
});

export const preCall = defineFunction({
  title: "Check an agent's call before it runs",
  // Takes who started a chat from the harness's own call, and waits for that at most eight seconds.
  callerBound: true,
  description:
    "The agent harness's pre-call hook: denies a call to a function on the guard's list, and in mode default_deny every function nobody classified for agents, for every agent session. Run by the harness; not for agents.",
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

const Mode = Schema.Literals(["list", "default_deny"]);

export const status = defineFunction({
  title: "Check whether the guard is working",
  description:
    "Whether the guard's hook is registered with the agent harness, its mode, the functions it denies to agents, and how many functions wait for a person to classify them.",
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
    /** MCP servers whose own read-only marks are believed for readOnlyOnly. */
    trustedMcpServers: Schema.Array(Schema.String),
    /** Session reads the guard keeps to the chat they are called from (ownSessionReads), as it runs now. */
    ownSessionReads: Schema.Array(Schema.String),
    /** Functions only a chat a person started may call, and those that also need a turn of theirs. */
    personChats: Schema.optionalKey(Schema.Array(Schema.String)),
    personTurns: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The harnesses whose chats count for both. */
    personHarnesses: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Of these functions, those for which every harness's chats count. */
    personAnyHarness: Schema.optionalKey(Schema.Array(Schema.String)),
    /** What chats may call only in a person's turn, what never, and the harnesses free of both. */
    limitedToTurns: Schema.optionalKey(Schema.Array(Schema.String)),
    limitedNever: Schema.optionalKey(Schema.Array(Schema.String)),
    unlimitedHarnesses: Schema.optionalKey(Schema.Array(Schema.String)),
    held_servers: Schema.optionalKey(Schema.Array(Schema.String)),
    mode: Mode,
    /**
     * Whether approval-gate's hook asks about every call: `standing`, `settling` for its first
     * seconds, or `away`. Calls that need it are refused unless it is `standing`. A guard from before
     * this check says nothing.
     */
    gate: Schema.optionalKey(Schema.Literals(["standing", "settling", "away"])),
    /** Whether agents may only read while the gate is not standing, as it runs now. */
    changesNeedGate: Schema.optionalKey(Schema.Boolean),
    /** Whether the guard has read the engine's functions; until then mode default_deny denies all. */
    registry_loaded: Schema.Boolean,
    /** Registered functions an agent cannot call until a person classifies them. */
    unclassified: Schema.Int,
  }),
  readOnly: true,
});

export const UsageUnavailable = Schema.TaggedStruct("UsageUnavailable", {
  reason: Schema.Literals(["refused", "starting"]),
});

export const dailyUsage = defineFunction({
  callerBound: true,
  description:
    "Daily calls admitted for each shared limit on registered functions. Only Connect may read these counters.",
  id: "agent-guard::daily-usage",
  input: Schema.Struct({}),
  internal: true,
  observable: false,
  output: Schema.Struct({
    configuration_id: Schema.NonEmptyString,
    counts: Schema.Array(
      Schema.Struct({
        functions: Schema.String,
        workers: Schema.Array(Schema.String),
        limit: Schema.Int,
        used: Schema.NullOr(Schema.Int),
      })
    ),
    observed_at: Schema.Int,
    resets_at: Schema.Int,
  }),
  error: UsageUnavailable,
  readOnly: true,
});

export const holdServer = defineFunction({
  answersUnnamed: true,
  callerBound: true,
  description:
    "Connect asks for approval of each call to an MCP server's tools.",
  id: "agent-guard::servers::hold",
  input: Schema.Struct({ server: Schema.String }),
  internal: true,
  observable: false,
  output: Schema.Struct({
    server: Schema.String,
    held: Schema.Literal(true),
    added_to_gate: Schema.Boolean,
  }),
  error: ServerNotHeld,
  onBehalf: "nobody_else",
});

export const releaseServer = defineFunction({
  answersUnnamed: true,
  callerBound: true,
  description: "Connect takes back the hold on one MCP server's tools.",
  id: "agent-guard::servers::release",
  input: Schema.Struct({ server: Schema.String }),
  internal: true,
  observable: false,
  output: Schema.Struct({ server: Schema.String, held: Schema.Literal(false) }),
  error: ServerNotHeld,
  onBehalf: "nobody_else",
});

const Class = Schema.Literals(["reads", "asks", "never"]);

/** Why an agent may or may not call a function, as agent-guard::functions says it. */
const Standing = Schema.Literals([
  "denied_by_list",
  "reads",
  "asks",
  "never",
  "reviewed_mark",
  "reviewed_unmarked",
  "unclassified",
]);

export const FunctionRow = Schema.Struct({
  function_id: Schema.String,
  namespace: Schema.String,
  worker: Schema.String,
  /** The version its worker reports, when it reports one. A person's reads or asks holds for this version only. */
  version: Schema.optionalKey(Schema.String),
  /** The function's own description, as it registered it. */
  description: Schema.String,
  standing: Standing,
  /** Who decided: the guard's list, the person, the definition, or a reviewed worker's mark. */
  decided_by: Schema.Literals([
    "list",
    "person",
    "definition",
    "mark",
    "nobody",
  ]),
  /** What the worker says of the function, which pre-fills a person's choice and decides nothing. */
  says_it_reads: Schema.Boolean,
  /** For `asks`: whether approval-gate holds it now. An `asks` the gate does not hold is denied. */
  gate_holds: Schema.optionalKey(Schema.Boolean),
  /**
   * True: in the mode that is set, a call the guard would let on still needs a read-only mark. The
   * guard asks for it at each call, a server's tool needing it from a server trustedMcpServers names,
   * and refuses the call without it.
   */
  needs_read_only_mark: Schema.optionalKey(Schema.Boolean),
  /** True: in mode default_deny only a chat a person started may call it, whatever its standing. */
  only_in_persons_chats: Schema.optionalKey(Schema.Boolean),
  /** A reads or asks the person chose for another worker or version of it, which no longer holds. */
  earlier_choice: Schema.optionalKey(
    Schema.Struct({
      class: Class,
      worker: Schema.String,
      version: Schema.optionalKey(Schema.String),
    })
  ),
});

export const functions = defineFunction({
  title: "List what agents may do",
  description:
    "The engine's functions as agents meet them: which may be called, which wait for the person's approval, which are refused, and which nobody classified yet.",
  id: "agent-guard::functions",
  input: Schema.Struct({
    only: Schema.optionalKey(
      Schema.Literals(["unclassified", "classified", "all"])
    ),
  }),
  output: Schema.Struct({
    held_servers: Schema.optionalKey(Schema.Array(Schema.String)),
    mode: Mode,
    registry_loaded: Schema.Boolean,
    functions: Schema.Array(FunctionRow),
  }),
  readOnly: true,
});

/** `asks` needs approval-gate to hold each call; without a gate to hold it, nothing is recorded. */
export class GateUnavailable extends Schema.TaggedError<GateUnavailable>()(
  "GateUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `approval-gate cannot hold these calls (${this.reason}), so asks was not recorded: install, start or repair approval-gate, or choose never`;
  }
}

export const classify = defineFunction({
  title: "Choose what agents may do",
  description:
    "A person's choice for functions agents call: reads (agents may use them), asks (each call waits for the person's approval in approval-gate) or never; clear forgets the choice. reads and asks hold for the worker and version registered now; in default_deny mode a never holds whichever worker or version registers the function. Not for agents.",
  id: "agent-guard::classify",
  input: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({ function_id: Schema.String, namespace: Schema.String })
    ).check(Schema.isMinLength(1)),
    class: Schema.Literals(["reads", "asks", "never", "clear"]),
  }),
  output: Schema.Struct({
    classified: Schema.Int,
    /** Functions not registered now: a choice binds to the worker and version that registered it. */
    not_registered: Schema.Array(Schema.String),
    /** Functions of a worker connected on two versions at once: no reads or asks is recorded for them. */
    several_versions: Schema.Array(Schema.String),
    /** For `asks`: the ids added to approval-gate's always_ask, which holds each call for the person. */
    held_by_gate: Schema.Array(Schema.String),
  }),
  error: GateUnavailable,
  // It changes what agents may call on the person's own engine, and reaches nobody else. Only a
  // person sets it: the guard's own list denies it to agents.
  onBehalf: "nobody_else",
});

export const refresh = defineFunction({
  description:
    "Reads the engine's functions again. The target of the guard's observer of engine::on-functions-changed; it takes nothing from its input.",
  id: "agent-guard::registry::refresh",
  input: Schema.Struct({}),
  output: Schema.Struct({ functions: Schema.Int }),
  internal: true,
  onBehalf: "nobody_else",
});

export type GuardClass = typeof Class.Type;
