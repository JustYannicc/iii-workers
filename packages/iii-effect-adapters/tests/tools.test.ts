// iii functions as effect/ai tools, driven by a scripted model on a worker with no engine:
// the model asks for a tool, the toolkit calls the function, the model answers from the result.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Predicate, Schema, Stream } from "effect";
import { Chat, LanguageModel, Tool } from "effect/ai";
import type { Prompt, Response } from "effect/ai";
import { defineFunction, implement, serve } from "iii-effect";

import {
  functionIdOf,
  toolFromContract,
  toolkitFromContracts,
  toolkitFromEngine,
  toolName,
} from "../src/tools.ts";
import type { IiiToolkit } from "../src/tools.ts";
import { testWorker } from "./support/test-worker.ts";

class NoForecast extends Schema.TaggedError<NoForecast>()("NoForecast", {
  city: Schema.String,
}) {}

const forecast = defineFunction({
  description: "Tomorrow's weather for a city.",
  error: NoForecast,
  id: "weather::forecast",
  input: Schema.Struct({
    city: Schema.String.annotate({ description: "City name, e.g. Chicago" }),
  }),
  output: Schema.Struct({ celsius: Schema.Int, city: Schema.String }),
});

const forecastLive = implement(forecast, ({ city }) =>
  city === "Atlantis"
    ? Effect.fail(new NoForecast({ city }))
    : Effect.succeed({ celsius: 7, city })
);

// The JSON Schemas below are what `engine::functions::info` answered on iii 0.27.1.
const STATE_GET_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  properties: { key: { type: "string" }, scope: { type: "string" } },
  required: ["key", "scope"],
  type: "object",
};

const info = defineFunction({
  description: "Stand-in for the engine's function registry.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ functions: Schema.Array(Schema.Json) }),
});

const describedBy: Record<string, Schema.Json> = {
  "weather::forecast": {
    description: "Tomorrow's weather for a city.",
    function_id: "weather::forecast",
  },
  "kv::flag": { description: null, function_id: "kv::flag" },
  "kv::get": {
    description: "Read a value.",
    function_id: "kv::get",
    request_schema: STATE_GET_SCHEMA,
  },
};

const infoLive = implement(info, ({ function_ids }) =>
  Effect.succeed({
    functions: function_ids.map(
      (id) => describedBy[id] ?? { error: "not_found", function_id: id }
    ),
  })
);

const kvGet = defineFunction({
  description: "Read a value.",
  id: "kv::get",
  input: Schema.Struct({ key: Schema.String, scope: Schema.String }),
  output: Schema.Json,
});

const kvGetLive = implement(kvGet, ({ key, scope }) =>
  Effect.succeed(`${scope}/${key}`)
);

const worker = serve(forecastLive, infoLive, kvGetLive).pipe(
  Layer.provideMerge(testWorker())
);

interface Seen {
  description: string | undefined;
  name: string;
  parameters: unknown;
}

const finish = (reason: "stop" | "tool-calls"): Response.PartEncoded => ({
  reason,
  type: "finish",
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
});

const toolResults = (prompt: Prompt.Prompt) =>
  prompt.content.flatMap((message) =>
    message.role === "tool"
      ? message.content.filter((part) => part.type === "tool-result")
      : []
  );

/**
 * A model that calls its first tool once with `params`, then answers with the JSON of the tool
 * result it got back. It records the tools it was shown.
 */
const scripted = (params: unknown, shown: Seen[]) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) =>
        Effect.sync(() => {
          for (const tool of options.tools) {
            shown.push({
              description: tool.description,
              name: String(tool.name),
              parameters: Tool.getJsonSchema(tool),
            });
          }
          const [result] = toolResults(options.prompt);
          const [tool] = options.tools;
          if (result === undefined && tool !== undefined) {
            return [
              {
                id: "call-1",
                name: String(tool.name),
                params,
                type: "tool-call",
              },
              finish("tool-calls"),
            ];
          }
          const answer = {
            isFailure: result?.isFailure,
            result: result?.result,
          };
          return [
            { text: JSON.stringify(answer), type: "text" },
            finish("stop"),
          ];
        }),
      streamText: () => Stream.empty,
    })
  );

/** Two rounds of a chat: the tool call and its result, then the model's answer. */
const converse = (kit: IiiToolkit, params: unknown, shown: Seen[] = []) =>
  Effect.gen(function* twoRounds() {
    const chat = yield* Chat.fromPrompt("What does the tool say?");
    const first = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    const second = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    return {
      answer: JSON.parse(second.text) as unknown,
      results: first.toolResults.map((part) => ({
        isFailure: part.isFailure,
        name: part.name,
        result: part.encodedResult,
      })),
    };
  }).pipe(Effect.provide([kit.handlers, scripted(params, shown)]));

const run = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof worker>>
) => await Effect.runPromise(effect.pipe(Effect.provide(worker)));

await test("function ids map to the tool names iii's providers use", async () => {
  const names = await Effect.runPromise(
    Effect.all([
      toolName("weather::forecast"),
      toolName("engine::functions::info"),
      functionIdOf("engine__functions__info"),
      toolName("plain-id"),
    ])
  );
  assert.deepEqual(names, [
    "weather__forecast",
    "engine__functions__info",
    "engine::functions::info",
    "plain-id",
  ]);
});

await test("ids with no round-trippable, provider-legal name fail with ToolNameInvalid", async () => {
  const invalid = {
    // `a_::b` and `a::_b` both encode to `a___b`, which reads back as the second only.
    collides: toolName("a_::b"),
    dot: toolName("mcp::linear::list.issues"),
    empty: toolName(""),
    length: toolName(`long::${"x".repeat(60)}`),
    "name with ::": functionIdOf("a::b"),
    underscores: toolName("a__b::c"),
  };
  const tags = await Effect.runPromise(
    Effect.all(
      Object.entries(invalid).map(([label, attempt]) =>
        Effect.map(Effect.flip(attempt), (error) => [label, error._tag])
      )
    )
  );
  for (const [label, tag] of tags) {
    assert.equal(tag, "ToolNameInvalid", label);
  }
  assert.equal(await Effect.runPromise(toolName("a::_b")), "a___b");
});

await test("a contract's tool shows its description and input schema to the model", async () => {
  const tool = await Effect.runPromise(toolFromContract(forecast));
  assert.equal(tool.name, "weather__forecast");
  assert.equal(tool.failureMode, "return");
  assert.equal(tool.description, "Tomorrow's weather for a city.");
  assert.deepEqual(Tool.getJsonSchema(tool), {
    additionalProperties: true,
    properties: {
      city: { description: "City name, e.g. Chicago", type: "string" },
    },
    required: ["city"],
    type: "object",
  });
});

await test("a contract tool: call, result, answer", async () => {
  const shown: Seen[] = [];
  const outcome = await run(
    Effect.flatMap(toolkitFromContracts(forecast), (kit) =>
      converse(kit, { city: "Chicago" }, shown)
    )
  );
  assert.deepEqual(outcome.results, [
    {
      isFailure: false,
      name: "weather__forecast",
      result: { celsius: 7, city: "Chicago" },
    },
  ]);
  assert.deepEqual(outcome.answer, {
    isFailure: false,
    result: { celsius: 7, city: "Chicago" },
  });
  assert.equal(shown[0]?.name, "weather__forecast");
});

await test("a typed failure goes back to the model as a failed tool result", async () => {
  const outcome = await run(
    Effect.flatMap(toolkitFromContracts(forecast), (kit) =>
      converse(kit, { city: "Atlantis" })
    )
  );
  assert.deepEqual(outcome.answer, {
    isFailure: true,
    result: { _tag: "NoForecast", city: "Atlantis" },
  });
});

await test("bad parameters from the model are a failed tool result, not a crash", async () => {
  const outcome = await run(
    Effect.flatMap(toolkitFromContracts(forecast), (kit) =>
      converse(kit, { town: 42 })
    )
  );
  const [result] = outcome.results;
  assert.equal(result?.isFailure, true);
  assert.match(JSON.stringify(result?.result), /ToolParameterValidationError/u);
});

await test("a call that fails outside the contract is a CallFailed tool result", async () => {
  const missing = defineFunction({
    description: "Nobody serves this.",
    id: "nobody::home",
    input: Schema.Struct({}),
    output: Schema.Null,
  });
  const outcome = await run(
    Effect.flatMap(toolkitFromContracts(missing), (kit) => converse(kit, {}))
  );
  assert.deepEqual(outcome.answer, {
    isFailure: true,
    result: {
      _tag: "CallFailed",
      code: "function_not_found",
      functionId: "nobody::home",
      message: "nobody::home is not registered",
    },
  });
});

await test("a crash reaches the model as CallFailed's fields only: no stack, no host path", async () => {
  const crash = defineFunction({
    description: "Always crashes.",
    id: "crash::now",
    input: Schema.Struct({}),
    output: Schema.Null,
  });
  const crashLive = implement(crash, () =>
    Effect.die(new Error(`broke in ${process.cwd()}/src/secret.ts`))
  );
  const outcome = await Effect.runPromise(
    Effect.flatMap(toolkitFromContracts(crash), (kit) =>
      converse(kit, {})
    ).pipe(
      Effect.provide(serve(crashLive).pipe(Layer.provideMerge(testWorker())))
    )
  );
  const [result] = outcome.results;
  assert.equal(result?.isFailure, true);
  const failure: unknown = result?.result;
  assert.deepEqual(
    Object.keys(Predicate.isObject(failure) ? failure : {}).toSorted(),
    ["_tag", "code", "functionId", "message"]
  );
  const text = JSON.stringify(result?.result);
  assert.match(text, /broke in/u);
  assert.doesNotMatch(
    text,
    new RegExp(process.cwd().replaceAll("/", "\\/"), "u")
  );
  assert.doesNotMatch(text, /\bat .+:\d+:\d+/u);
});

await test("engine tools take their schema from engine::functions::info and call the function", async () => {
  const shown: Seen[] = [];
  const outcome = await run(
    Effect.flatMap(toolkitFromEngine(["kv::get", "kv::flag"]), (kit) =>
      converse(kit, { key: "k", scope: "s" }, shown)
    )
  );
  assert.deepEqual(outcome.answer, { isFailure: false, result: "s/k" });
  assert.deepEqual(
    shown.slice(0, 2).map(({ description, name, parameters }) => ({
      description,
      name,
      parameters,
    })),
    [
      {
        description: "Read a value.",
        name: "kv__get",
        parameters: {
          properties: { key: { type: "string" }, scope: { type: "string" } },
          required: ["key", "scope"],
          type: "object",
        },
      },
      {
        description: "kv::flag",
        name: "kv__flag",
        parameters: { additionalProperties: true, type: "object" },
      },
    ]
  );
});

await test("engine tools leave validation to the callee, whose refusal reaches the model", async () => {
  const outcome = await run(
    Effect.flatMap(toolkitFromEngine(["kv::get"]), (kit) =>
      converse(kit, { scope: "s" })
    )
  );
  const [result] = outcome.results;
  assert.equal(result?.isFailure, true);
  assert.partialDeepStrictEqual(result?.result, {
    _tag: "CallFailed",
    code: "invalid_input",
    functionId: "kv::get",
  });
  assert.match(JSON.stringify(result?.result), /invalid input for kv::get/u);
});

await test("a function the engine does not describe fails the toolkit with FunctionUnavailable", async () => {
  const error = await run(
    Effect.flip(toolkitFromEngine(["kv::get", "nobody::home"]))
  );
  assert.deepEqual(
    {
      functionId: error._tag === "FunctionUnavailable" ? error.functionId : "",
      tag: error._tag,
    },
    { functionId: "nobody::home", tag: "FunctionUnavailable" }
  );
});

await test("a typed failure through an engine tool reaches the model as undecodable, never raw", async () => {
  const outcome = await run(
    Effect.flatMap(toolkitFromEngine(["weather::forecast"]), (kit) =>
      converse(kit, { city: "Atlantis" })
    )
  );
  const [result] = outcome.results;
  assert.equal(result?.isFailure, true);
  assert.partialDeepStrictEqual(result?.result, {
    _tag: "CallFailed",
    code: "undecodable_failure",
    functionId: "weather::forecast",
  });
  assert.match(JSON.stringify(result?.result), /failed with NoForecast/u);
});
