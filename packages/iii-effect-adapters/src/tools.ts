/* oxlint-disable max-classes-per-file -- two tagged errors; one module reads better than three. */
// iii functions as `effect/ai` tools, so an agent written in Effect can use anything on the
// engine: a tool per function contract, or per function the engine describes, run by a call.
/**
 * Built on `effect/ai`, which Effect 4.2.1 marks `@stability unstable`: its `Tool` and `Toolkit`
 * shapes may change in a minor release, and this module changes with them.
 *
 * @module
 */
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Predicate,
  Schema,
} from "effect";
import type { JsonSchema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { call, CallFailed, defineFunction } from "iii-effect";
import type { FunctionSpec, IIIWorker, WireSchema } from "iii-effect";

// What OpenAI accepts as a tool name (Anthropic allows up to 128), and what Effect's MCP client
// enforces. Gemini also wants a letter or `_` first, which is not checked.
const LEGAL_NAME = /^[\w-]+$/u;
const MAX_NAME_LENGTH = 64;

/** A function id that has no tool name a provider accepts and that reads back as the same id. */
export class ToolNameInvalid extends Schema.TaggedError<ToolNameInvalid>()(
  "ToolNameInvalid",
  { functionId: Schema.String, name: Schema.String, reason: Schema.String }
) {}

// The codec iii's own provider workers use (llm-router `provider_scaffold/names.rs`), so a model
// sees one name for a function whether Effect or the router offers it.
const encodeName = (functionId: string) => functionId.replaceAll("::", "__");
const decodeName = (name: string) => name.replaceAll("__", "::");

const checked = (functionId: string, name: string) => {
  const fail = (reason: string) =>
    Effect.fail(new ToolNameInvalid({ functionId, name, reason }));
  if (!LEGAL_NAME.test(name)) {
    return fail("a tool name holds only letters, digits, `_` and `-`");
  }
  if (name.length > MAX_NAME_LENGTH) {
    return fail(`a tool name is at most ${MAX_NAME_LENGTH} characters`);
  }
  if (decodeName(name) !== functionId || encodeName(functionId) !== name) {
    return fail(
      "`_` next to `::` or `__` in the id does not read back as the same id"
    );
  }
  return Effect.succeed({ functionId, name });
};

/** The tool name of a function id: `a::b` becomes `a__b`. */
export const toolName = (functionId: string) =>
  Effect.map(checked(functionId, encodeName(functionId)), ({ name }) => name);

/** The function id of a tool name: `a__b` becomes `a::b`. */
export const functionIdOf = (name: string) =>
  Effect.map(checked(decodeName(name), name), ({ functionId }) => functionId);

/**
 * A tool as both toolkits hold it: parameters, result and failure cross as JSON, and failures go
 * back to the model as a tool result instead of failing the generation.
 */
export type IiiTool = Tool.Tool<
  string,
  {
    readonly parameters: WireSchema<unknown>;
    readonly success: WireSchema<unknown>;
    readonly failure: WireSchema<unknown>;
    readonly failureMode: "return";
  }
>;

/** Tools for `generateText({ toolkit })`, and the Layer of their handlers, which call the engine. */
export interface IiiToolkit {
  readonly toolkit: Toolkit.Toolkit<Record<string, IiiTool>>;
  readonly handlers: Layer.Layer<Tool.Handler<string>, never, IIIWorker>;
}

/**
 * The tool for a contract: the name from its id, its description, its input as parameters, its
 * output as success, and its typed failures or a `CallFailed` as the failure the model sees. A
 * `CallFailed` reaches the model as its fields (`code`, `functionId`, `message`, and `origin`,
 * the id of a function further down the chain when that one failed); its `message` is the callee's own text: for a
 * crash, the defect's message with the callee host's paths taken out (no stack), so whatever
 * internals that message carries reach the model.
 */
export const toolFromContract = <I, O, E>(contract: FunctionSpec<I, O, E>) =>
  Effect.map(toolName(contract.id), (name) =>
    Tool.make(name, {
      description: contract.description,
      failure:
        contract.error === undefined
          ? CallFailed
          : Schema.Union([contract.error, CallFailed]),
      failureMode: "return",
      parameters: contract.input,
      success: contract.output,
    })
  );

// Built per contract so each handler keeps its contract's types; the contexts merge into one
// Layer, keyed by tool, as `Toolkit.toLayer` would build it.
const contractEntry = Effect.fnUntraced(function* contractEntry<I, O, E>(
  contract: FunctionSpec<I, O, E>
) {
  const tool = yield* toolFromContract(contract);
  const handlers = Toolkit.make(tool).toHandlers(
    Effect.gen(function* contractHandlers() {
      const worker = yield* Effect.context<IIIWorker>();
      return {
        [tool.name]: (params: I) =>
          call(contract, params).pipe(Effect.provide(worker)),
      };
    })
  );
  return { handlers, tool };
});

interface Entry {
  readonly tool: IiiTool;
  readonly handlers: Effect.Effect<
    Context.Context<Tool.Handler<string>>,
    never,
    IIIWorker
  >;
}

const assemble = (entries: readonly Entry[]): IiiToolkit => ({
  handlers: Layer.effectContext(
    Effect.map(Effect.all(entries.map((entry) => entry.handlers)), (contexts) =>
      Context.mergeAll(...contexts)
    )
  ),
  toolkit: Toolkit.make(...entries.map((entry) => entry.tool)),
});

/** One toolkit for a set of contracts. Each tool's handler is `call(contract, params)`. */
export const toolkitFromContracts = (
  // oxlint-disable-next-line typescript/no-explicit-any -- each contract keeps its own types; any lets a mixed list in
  ...contracts: readonly FunctionSpec<any, any, any>[]
): Effect.Effect<IiiToolkit, ToolNameInvalid> =>
  Effect.map(
    Effect.all(contracts.map((contract) => contractEntry(contract))),
    assemble
  );

/** `engine::functions::info` did not describe a function: the engine answered `not_found` or `forbidden`. */
export class FunctionUnavailable extends Schema.TaggedError<FunctionUnavailable>()(
  "FunctionUnavailable",
  { functionId: Schema.String, reason: Schema.String }
) {}

const Missing = Schema.Struct({
  error: Schema.String,
  function_id: Schema.String,
});

const Detail = Schema.Struct({
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  function_id: Schema.String,
  // A JSON Schema object, `true`, or absent when the function declares none.
  request_schema: Schema.optionalKey(Schema.Unknown),
});

// The engine's batch form: one call for up to 32 ids, a marker instead of a failure per bad id.
const describe = defineFunction({
  description: "Describe functions: their schemas, owner and observers.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Union([Missing, Detail])),
  }),
});
const BATCH = 32;

// A function with no request schema still has to look like an object to a provider.
const ANY_OBJECT: JsonSchema.JsonSchema = {
  additionalProperties: true,
  type: "object",
};

const parametersOf = (schema: unknown): JsonSchema.JsonSchema => {
  if (!Predicate.isObject(schema)) {
    return ANY_OBJECT;
  }
  const { $schema: _dialect, ...parameters } = schema;
  return parameters;
};

const engineEntry = Effect.fnUntraced(function* engineEntry(
  detail: typeof Detail.Type
) {
  const id = detail.function_id;
  const name = yield* toolName(id);
  const description = detail.description ?? id;
  // The callee validates the parameters; its refusal comes back to the model as a CallFailed.
  const untyped = defineFunction({
    description,
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });
  const tool = Tool.dynamic(name, {
    description,
    failure: CallFailed,
    failureMode: "return",
    parameters: parametersOf(detail.request_schema),
    success: Schema.Unknown,
  });
  const handlers = Toolkit.make(tool).toHandlers(
    Effect.gen(function* engineHandlers() {
      const worker = yield* Effect.context<IIIWorker>();
      return {
        [name]: (params: unknown) =>
          call(untyped, params).pipe(Effect.provide(worker)),
      };
    })
  );
  return { handlers, tool };
});

/**
 * Tools for functions this worker has no contract for, from what `engine::functions::info` says
 * about them: their JSON Schema as parameters, unchecked here (the model's arguments go to the
 * function as they are, and its refusal comes back as a `CallFailed`), and any JSON as the
 * result. A snapshot: built once, never refreshed.
 *
 * The schemas go to the provider as the engine wrote them. Effect's OpenAI and Anthropic
 * providers send tools as strict unless told otherwise, and rewrite only schemas they derive
 * from Effect Schemas, not these: OpenAI's strict mode wants `additionalProperties: false` and
 * every property required, which few engine schemas have (iii-effect's say
 * `additionalProperties: true`). Set the provider's `strictJsonSchema: false` for these tools.
 * A function whose request schema is not an object (a plain string, say) makes a tool most
 * providers refuse.
 */
export const toolkitFromEngine = Effect.fnUntraced(function* toolkitFromEngine(
  functionIds: readonly string[]
) {
  yield* Effect.forEach(functionIds, toolName, { discard: true });
  const entries: Entry[] = [];
  for (const batch of Arr.chunksOf(functionIds, BATCH)) {
    const { functions } = yield* call(describe, { function_ids: batch });
    for (const described of functions) {
      if ("error" in described) {
        return yield* new FunctionUnavailable({
          functionId: described.function_id,
          reason: described.error,
        });
      }
      entries.push(yield* engineEntry(described));
    }
  }
  return assemble(entries);
});
