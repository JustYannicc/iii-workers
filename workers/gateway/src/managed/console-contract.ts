// The three questions the engine asks about a session on the console's restricted port: whether it
// may connect, register a function and observe one. The engine calls them by id (see
// examples/pool-runtime/managed/console_port.py) and refuses while nobody serves them. Only a
// managed gateway started for a console has them.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** Where console sessions live. The pool's workers and functions are in the engine's default one. */
export const CONSOLE_NAMESPACE = "console";

export class ConsoleRefused extends Schema.TaggedError<ConsoleRefused>()(
  "ConsoleRefused",
  {}
) {}

const guard = {
  unguarded:
    "It is itself a rule, asked by the engine for a session that is not admitted yet.",
};

export const consoleAdmit = defineFunction({
  description:
    "Admit a session on the console port: only into the console namespace, without the engine functions every port allows.",
  error: ConsoleRefused,
  guard,
  id: "gateway::console::admit",
  input: Schema.Struct({
    headers: Schema.Record(Schema.String, Schema.String),
  }),
  internal: true,
  // Headers can carry a browser's cookies.
  observable: false,
  output: Schema.Struct({
    forbidden_functions: Schema.Array(Schema.String),
    namespaces: Schema.Struct({
      [CONSOLE_NAMESPACE]: Schema.Array(Schema.String),
    }),
  }),
  readOnly: true,
});

export const consoleRegister = defineFunction({
  description:
    "Let a session on the console port register the console's own functions and its tabs' handlers, and nothing else.",
  error: ConsoleRefused,
  guard,
  id: "gateway::console::register",
  input: Schema.Struct({
    args_format: Schema.optional(Schema.Unknown),
    description: Schema.optional(Schema.NullOr(Schema.String)),
    function_id: Schema.String,
    metadata: Schema.optional(Schema.Unknown),
    namespace: Schema.String,
  }),
  internal: true,
  observable: false,
  output: Schema.Struct({ function_id: Schema.String }),
  readOnly: true,
});

export const consoleObserve = defineFunction({
  description:
    "Let a session on the console port observe the engine's worker changes and the console's own functions, and nothing else.",
  error: ConsoleRefused,
  guard,
  id: "gateway::console::observe",
  input: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.String,
    observer_id: Schema.String,
    target_function_id: Schema.String,
    target_namespace: Schema.String,
  }),
  internal: true,
  observable: false,
  output: Schema.Struct({ function_id: Schema.String }),
  readOnly: true,
});
