// The engine's rules for an agent's calls, asked before each tool call an `effect/ai` loop makes in
// a worker: the pre-call hooks iii's harness runs for its own agents, run the way it runs them.
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

/** A tool call as the hooks see it. `arguments` is the call's JSON. */
export interface GateCall {
  readonly id: string;
  readonly functionId: string;
  readonly arguments: unknown;
}

/** The chain's answer: run (with the arguments as the hooks left them), or refuse. */
export type GateVerdict =
  | { readonly decision: "allow"; readonly arguments: unknown }
  | {
      readonly decision: "deny" | "hold";
      readonly reason: string;
      readonly by: string;
    };

/**
 * Asks before a model's tool call runs. Every toolkit in this package needs one, so a worker
 * cannot hand a model the engine's functions without saying which rules apply.
 */
export class ToolGate extends Context.Service<
  ToolGate,
  { readonly check: (toolCall: GateCall) => Effect.Effect<GateVerdict> }
>()("iii-effect-adapters/ToolGate") {}

const PRE_CALL = "harness::hook::on-pre-call";
// approval-gate's hook parks a held call in a harness turn; outside one nothing would resume it.
// Its dry run answers the same question and writes nothing.
const APPROVAL_GATE = "approval::gate";

const Observer = Schema.Struct({
  args: Schema.optionalKey(Schema.Unknown),
  function_id: Schema.String,
  id: Schema.String,
  state: Schema.optionalKey(Schema.String),
  target: Schema.Struct({
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

const listObservers = defineFunction({
  description: "List observers.",
  id: "engine::observers::list",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ observers: Schema.Array(Observer) }),
});

const HookArgs = Schema.Struct({
  functions: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  input: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  // As the harness parses them (`HookBinding::parse`): an observer whose args
  // do not read this way is skipped there, so it is skipped here too.
  on_error: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["fail_open", "fail_closed"]))
  ),
  priority: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  sessions: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  timeout_ms: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
  ),
});
const decodeArgs = Schema.decodeUnknownOption(HookArgs);

interface Binding {
  readonly target: string;
  readonly namespace: string | undefined;
  readonly functions: readonly string[] | undefined;
  readonly sessions: readonly string[] | undefined;
  readonly input: readonly string[] | undefined;
  readonly priority: number;
  readonly timeout: Duration.Duration;
  readonly failClosed: boolean;
}

const escape = (char: string) =>
  char.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

// globset's syntax as the harness uses it: `*` spans `::`, `?`, `[...]`, `{a,b}`.
const globRegExp = (glob: string) => {
  let source = "";
  let alternatives = 0;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob.charAt(index);
    if (char === "*") {
      source += ".*";
    } else if (char === "?") {
      source += ".";
    } else if (char === "[") {
      const end = glob.indexOf("]", index + 2);
      if (end === -1) {
        source += "\\[";
      } else {
        const body = glob.slice(index + 1, end).replace(/^!/u, "^");
        source += `[${body.replaceAll("\\", "\\\\")}]`;
        index = end;
      }
    } else if (char === "{") {
      alternatives += 1;
      source += "(?:";
    } else if (char === "}" && alternatives > 0) {
      alternatives -= 1;
      source += ")";
    } else if (char === "," && alternatives > 0) {
      source += "|";
    } else if (char === "\\" && index + 1 < glob.length) {
      index += 1;
      source += escape(glob.charAt(index));
    } else {
      source += escape(char);
    }
  }
  return new RegExp(`^${source}$`, "u");
};

/** Whether `globs` select `candidate`; none, or an empty list, selects everything. */
export const globsMatch = (
  globs: readonly string[] | undefined,
  candidate: string
) =>
  globs === undefined ||
  globs.length === 0 ||
  globs.some((glob) => {
    try {
      return globRegExp(glob).test(candidate);
    } catch {
      return false;
    }
  });

// `<namespace>/<id>` when the part before the first `/` is not empty and has no `:`, else bare:
// the harness's `split_namespace_pattern`.
const splitNamespace = (pattern: string): [string | undefined, string] => {
  const slash = pattern.indexOf("/");
  if (slash > 0 && !pattern.slice(0, slash).includes(":")) {
    return [pattern.slice(0, slash), pattern.slice(slash + 1)];
  }
  return [undefined, pattern];
};

const GLOB_CHARS = /[*?[{]/u;

// What one `functions` entry selects in `namespace`, read as the harness reads it: a qualifier
// with no id is `*`; an empty or glob qualifier reads as bare; another namespace selects nothing.
const idGlobOf = (glob: string, namespace: string): string | undefined => {
  const [qualifier, rest] = splitNamespace(glob.replace(/^\/+/u, ""));
  const stray = glob.startsWith("/") || rest.startsWith("/");
  const scope = stray ? "" : qualifier;
  const id = rest.replace(/^\/+/u, "");
  if (scope === undefined) {
    return id;
  }
  if (id === "") {
    return "*";
  }
  if (scope === "" || GLOB_CHARS.test(scope)) {
    return id;
  }
  return scope === namespace ? id : undefined;
};

// The engine's sandbox router answers `sandbox::<op>` for its adapter's `<adapter>::<op>`, and a
// hook on one is asked for the other. The harness learns which adapters exist from the sandbox
// router; a worker cannot, so this errs stricter: the default adapter, and any `sandbox-…`
// adapter a hook's globs or the call itself name, count as aliases.
const SANDBOX_ADAPTER = "sandbox-libkrun";
const ADAPTER = /^sandbox-[^:*?[{]+$/u;

const splitId = (id: string): [string, string] | undefined => {
  const split = id.indexOf("::");
  return split === -1 ? undefined : [id.slice(0, split), id.slice(split + 2)];
};

const aliasesOf = (
  functionId: string,
  globIds: readonly string[]
): string[] => {
  const parts = splitId(functionId);
  if (parts === undefined) {
    return [];
  }
  const [prefix, op] = parts;
  if (ADAPTER.test(prefix)) {
    return [`sandbox::${op}`];
  }
  if (prefix !== "sandbox") {
    return [];
  }
  const named = globIds.flatMap((glob) => {
    const adapter = splitId(glob)?.[0];
    return adapter !== undefined && ADAPTER.test(adapter) ? [adapter] : [];
  });
  return [...new Set([SANDBOX_ADAPTER, ...named])].map(
    (adapter) => `${adapter}::${op}`
  );
};

/** Whether an observer's `functions` globs select `functionId` in `namespace`, as the harness decides. */
export const functionsMatch = (
  globs: readonly string[] | undefined,
  namespace: string,
  functionId: string
) => {
  if (globs === undefined || globs.length === 0) {
    return true;
  }
  const ids = globs.flatMap((glob) => idGlobOf(glob, namespace) ?? []);
  return (
    ids.length > 0 &&
    [functionId, ...aliasesOf(functionId, ids)].some((id) =>
      globsMatch(ids, id)
    )
  );
};

const byteOrder = (a: string, b: string) => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/**
 * Where a call of `functionId` with no namespace runs, as the SDK routes the toolkits' calls:
 * the engine's and configuration's builtins in `default`, everything else where this worker
 * runs.
 */
const callNamespaceOf = (functionId: string) =>
  functionId.startsWith("engine::") || functionId.startsWith("configuration::")
    ? "default"
    : ownNamespace();

/** The namespace this worker registers in, read as the SDK and the harness read it. */
const ownNamespace = () => {
  const configured = process.env.III_NAMESPACE;
  return configured !== undefined && configured.trim() !== ""
    ? configured
    : "default";
};

const bindingOf = (observer: typeof Observer.Type): Binding | undefined => {
  const args = Option.getOrUndefined(decodeArgs(observer.args ?? {}));
  if (args === undefined) {
    // The harness skips an observer whose args it cannot read.
    return undefined;
  }
  return {
    failClosed: args.on_error !== "fail_open",
    functions: args.functions ?? undefined,
    input: args.input ?? undefined,
    namespace: observer.target.namespace ?? undefined,
    priority: args.priority ?? 0,
    sessions: args.sessions ?? undefined,
    target: observer.target.function_id,
    timeout: Duration.millis(args.timeout_ms ?? 5000),
  };
};

const ENVELOPE = [
  "point",
  "session_id",
  "turn_id",
  "step",
  "depth",
  "metadata",
  "own_namespace",
  "agent_id",
] as const;

const copyPath = (source: unknown, segments: readonly string[]): unknown => {
  const [first, ...rest] = segments;
  if (first === undefined) {
    return source;
  }
  if (!Predicate.isObject(source)) {
    return undefined;
  }
  const each = first.endsWith("[]");
  const name = each ? first.slice(0, -2) : first;
  const child = (source as Record<string, unknown>)[name];
  if (child === undefined) {
    return undefined;
  }
  const value =
    each && Array.isArray(child)
      ? child.map((item) => copyPath(item, rest) ?? null)
      : copyPath(child, rest);
  // A path that ends in nothing is left out whole: `{ arguments: undefined }` is no JSON, and a hook
  // that asks for one argument would then refuse every call without it.
  return value === undefined ? undefined : { [name]: value };
};

const merge = (into: Record<string, unknown>, from: unknown) => {
  if (!Predicate.isObject(from)) {
    return;
  }
  for (const [key, value] of Object.entries(from)) {
    const existing = into[key];
    if (Predicate.isObject(existing) && Predicate.isObject(value)) {
      merge(existing, value);
    } else {
      into[key] = value;
    }
  }
};

/** The envelope plus the fields a target asked for, as the harness projects its input. */
export const project = (
  input: Record<string, unknown>,
  paths: readonly string[] | undefined
) => {
  if (paths === undefined) {
    return input;
  }
  const out: Record<string, unknown> = {};
  for (const key of ENVELOPE) {
    if (input[key] !== undefined) {
      out[key] = input[key];
    }
  }
  for (const path of paths) {
    merge(out, copyPath(input, path.split(".").filter(Boolean)));
  }
  return out;
};

const untyped = (id: string) =>
  defineFunction({
    description: id,
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

// A hook's answer read field by field, as the harness's `parse_output` reads it, so an answer
// with a stray field type still denies.
const fieldOf = (answer: unknown, key: string): unknown =>
  Predicate.hasProperty(answer, key) ? answer[key] : undefined;

type Outcome =
  | { readonly kind: "continue"; readonly arguments: unknown }
  | { readonly kind: "deny" | "hold"; readonly reason: string };

interface CallInput {
  readonly arguments: unknown;
  readonly function_id: string;
  readonly id: string;
  readonly implicit_namespace: string;
  readonly namespace: string;
}

const ask = (
  binding: Binding,
  input: Record<string, unknown>,
  callInput: CallInput
) => {
  const dryRun = binding.target === APPROVAL_GATE;
  const target = dryRun ? "approval::evaluate" : binding.target;
  const payload = dryRun
    ? {
        arguments: callInput.arguments,
        // The arguments as `approval::gate` would get them here, so a policy's allow counts as it
        // does there. A gate that does not know the field ignores it.
        exact: true,
        function_id: callInput.function_id,
        implicit_namespace: callInput.implicit_namespace,
        namespace: callInput.namespace,
        session_id: input.session_id,
      }
    : project(input, binding.input);
  return call(untyped(target), payload, {
    timeout: binding.timeout,
    ...(binding.namespace === undefined
      ? {}
      : { namespace: binding.namespace }),
  }).pipe(
    Effect.map((answer): Outcome => {
      // Only approval::evaluate answers with `verdict`; every hook answers with `decision`.
      const decision = fieldOf(answer, dryRun ? "verdict" : "decision");
      const said = fieldOf(answer, "reason");
      const reason =
        typeof said === "string" ? said : `refused by ${binding.target}`;
      if (decision === "deny") {
        return { kind: "deny", reason };
      }
      if (decision === "hold" || decision === "needs_approval") {
        return { kind: "hold", reason };
      }
      const rewritten = fieldOf(fieldOf(answer, "mutations"), "arguments");
      return {
        arguments: rewritten === undefined ? callInput.arguments : rewritten,
        kind: "continue",
      };
    }),
    Effect.catchTag("CallFailed", (failed) =>
      Effect.succeed<Outcome>(
        binding.failClosed
          ? {
              kind: "deny",
              reason: `${binding.target} did not answer (${failed.code}), and it fails closed`,
            }
          : { arguments: callInput.arguments, kind: "continue" }
      )
    )
  );
};

/** Who the hooks are told is calling: the session their `sessions` globs match against. */
export interface HookSession {
  /** Hook observers scoped to harness sessions by glob see this id. One per agent run. */
  readonly sessionId: string;
  /** The agent profile, as `input.agent_id`. */
  readonly agentId?: string | undefined;
  /** As the harness's `options.metadata`. */
  readonly metadata?: unknown;
}

/**
 * Run the engine's pre-call chain for one call: the observers of `harness::hook::on-pre-call`
 * whose `sessions` and `functions` globs select it, in priority order (ties by target), each
 * seeing the arguments as the previous one left them; the first deny or hold ends it. A target
 * that fails or times out denies unless it observes with `on_error: fail_open`.
 */
export const runPreCallChain = Effect.fnUntraced(function* runPreCallChain(
  session: HookSession,
  toolCall: GateCall
) {
  // The toolkits call without a namespace: the call runs where the SDK routes it.
  const namespace = callNamespaceOf(toolCall.functionId);
  const listed = yield* call(listObservers, { function_id: PRE_CALL }).pipe(
    Effect.option
  );
  if (Option.isNone(listed)) {
    return {
      by: "engine::observers::list",
      decision: "deny",
      reason: "the engine's pre-call hooks could not be read",
    } satisfies GateVerdict;
  }
  const bindings = listed.value.observers
    .filter((observer) => observer.function_id === PRE_CALL)
    .filter(
      (observer) => observer.state === undefined || observer.state === "active"
    )
    .flatMap((observer) => bindingOf(observer) ?? [])
    .filter(
      (binding) =>
        globsMatch(binding.sessions, session.sessionId) &&
        functionsMatch(binding.functions, namespace, toolCall.functionId)
    )
    .toSorted(
      // Ties by target in byte order, as Rust's `str::cmp`.
      (a, b) => a.priority - b.priority || byteOrder(a.target, b.target)
    );
  let args = toolCall.arguments;
  for (const binding of bindings) {
    const callInput: CallInput = {
      arguments: args,
      function_id: toolCall.functionId,
      id: toolCall.id,
      implicit_namespace: namespace,
      namespace,
    };
    const input: Record<string, unknown> = {
      call: callInput,
      depth: 0,
      own_namespace: ownNamespace(),
      point: "pre_call",
      session_id: session.sessionId,
      step: 0,
      turn_id: `${session.sessionId}/${toolCall.id}`,
      ...(session.agentId === undefined ? {} : { agent_id: session.agentId }),
      ...(session.metadata === undefined ? {} : { metadata: session.metadata }),
    };
    const outcome = yield* ask(binding, input, callInput);
    if (outcome.kind !== "continue") {
      return {
        by: binding.target,
        decision: outcome.kind,
        reason: outcome.reason,
      } satisfies GateVerdict;
    }
    args = outcome.arguments;
  }
  return { arguments: args, decision: "allow" } satisfies GateVerdict;
});

/**
 * The gate an agent on this engine gets from the harness: its pre-call hooks (`approval-gate`,
 * guards such as `agent-guard`, and whatever else observes the point), read at each call. A
 * hold cannot wait outside a harness turn, so it refuses the call; hand the turn to
 * `harness::send` where a person should be able to approve.
 */
export const preCallHooks = (
  session: HookSession
): Layer.Layer<ToolGate, never, IIIWorker> =>
  Layer.effect(
    ToolGate,
    Effect.map(Effect.context<IIIWorker>(), (worker) =>
      ToolGate.of({
        check: (toolCall) =>
          runPreCallChain(session, toolCall).pipe(
            Effect.tap((verdict) =>
              Effect.annotateCurrentSpan({
                "iii.gate.by": verdict.decision === "allow" ? "" : verdict.by,
                "iii.gate.decision": verdict.decision,
                "iii.gate.function": toolCall.functionId,
              })
            ),
            Effect.provide(worker)
          ),
      })
    )
  );

/**
 * No gate: every call the model asks for runs. Only for tools that are this worker's own
 * business (a toolkit of its own pure functions), never for a toolkit of other workers'
 * functions, which is how a model would get around the engine's rules for agents.
 */
export const ungated: Layer.Layer<ToolGate> = Layer.succeed(
  ToolGate,
  ToolGate.of({
    check: (toolCall) =>
      Effect.succeed({ arguments: toolCall.arguments, decision: "allow" }),
  })
);
