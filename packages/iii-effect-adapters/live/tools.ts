// Proof on the engine in III_URL: a scripted model uses iii functions as tools, through a contract
// and through what the engine says about `state::get`. Leaves no function or state key behind.
//   III_URL=<engine> OTEL_ENABLED=false node packages/iii-effect-adapters/live/tools.ts
import { Effect, Layer, Schedule, Schema, Stream } from "effect";
import { Chat, LanguageModel } from "effect/ai";
import type { Prompt, Response } from "effect/ai";
import { call, defineFunction, implement, layer, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import { preCallHooks, ungated } from "../src/tool-gate.ts";
import type { ToolGate } from "../src/tool-gate.ts";
import { toolkitFromContracts, toolkitFromEngine } from "../src/tools.ts";
import type { IiiToolkit } from "../src/tools.ts";

class NoForecast extends Schema.TaggedError<NoForecast>()("NoForecast", {
  city: Schema.String,
}) {}

const forecast = defineFunction({
  description: "Tomorrow's weather for a city.",
  error: NoForecast,
  id: "signalbox-live-tools::forecast",
  input: Schema.Struct({ city: Schema.String }),
  output: Schema.Struct({ celsius: Schema.Int, city: Schema.String }),
});

const forecastLive = implement(forecast, ({ city }) =>
  city === "Atlantis"
    ? Effect.fail(new NoForecast({ city }))
    : Effect.succeed({ celsius: 7, city })
);

const registered = defineFunction({
  description: "Describe functions.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ function_id: Schema.String }),
});

const at = { key: `greeting-${process.pid}`, scope: "signalbox-live-tools" };

const finish = (reason: "stop" | "tool-calls"): Response.PartEncoded => ({
  reason,
  type: "finish",
  usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } },
});

// SCRIPTED: no real model is called. It calls its first tool once with `params`, then answers
// with the tool result it got back, so every line printed below came from the engine.
const scripted = (params: unknown) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) =>
        Effect.sync(() => {
          const seen = options.prompt.content.flatMap(
            (message): Prompt.ToolResultPart[] =>
              message.role === "tool"
                ? message.content.filter((part) => part.type === "tool-result")
                : []
          );
          const [tool] = options.tools;
          if (seen.length === 0 && tool !== undefined) {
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
          return [
            {
              text: `scripted answer: ${JSON.stringify(seen[0]?.result)}`,
              type: "text",
            },
            finish("stop"),
          ];
        }),
      streamText: () => Stream.empty,
    })
  );

let failures = 0;
const check = (label: string, ok: boolean) => {
  console.log(`${ok ? "ok    " : "FAILED"} ${label}`);
  if (!ok) {
    failures += 1;
  }
};

/** One tool call by the scripted model and its answer; returns the result the tool gave. */
const ask = (
  kit: IiiToolkit,
  params: unknown,
  gate: Layer.Layer<ToolGate, never, IIIWorker>
) =>
  Effect.gen(function* oneToolCall() {
    const chat = yield* Chat.fromPrompt("Use the tool.");
    const first = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    for (const part of first.toolCalls) {
      console.log(
        `  model -> tool ${part.name} ${JSON.stringify(part.params)}`
      );
    }
    const [result] = first.toolResults;
    console.log(
      `  tool -> model ${result?.isFailure === true ? "failure" : "success"} ${JSON.stringify(result?.encodedResult)}`
    );
    const second = yield* chat.generateText({
      prompt: [],
      toolkit: kit.toolkit,
    });
    console.log(`  ${second.text}`);
    return { encoded: result?.encodedResult, isFailure: result?.isFailure };
  }).pipe(
    Effect.provide([Layer.provide(kit.handlers, gate), scripted(params)])
  );

// The rules the engine's harness applies to its agents' calls, asked as one agent run.
const hooks = preCallHooks({
  sessionId: `signalbox-live-tools/${process.pid}`,
});

const program = Effect.gen(function* program() {
  console.log(
    "The model here is SCRIPTED: no real model was called. The tools and calls are real."
  );
  // Registration reaches the engine a moment after serve starts.
  yield* call(registered, { function_id: forecast.id }).pipe(
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 })
  );

  console.log(`\ncontract toolkit: ${forecast.id}`);
  const contracts = yield* toolkitFromContracts(forecast);
  const chicago = yield* ask(contracts, { city: "Chicago" }, hooks);
  check(
    "contract tool returns the function's result",
    chicago.isFailure === false &&
      JSON.stringify(chicago.encoded) === '{"celsius":7,"city":"Chicago"}'
  );
  const atlantis = yield* ask(contracts, { city: "Atlantis" }, hooks);
  check(
    "contract tool returns the typed failure to the model",
    atlantis.isFailure === true &&
      JSON.stringify(atlantis.encoded) ===
        '{"_tag":"NoForecast","city":"Atlantis"}'
  );

  console.log(
    `\nengine toolkit: state::get, served by the engine's state worker`
  );
  yield* call(stateSet, { ...at, value: "hello from state" });
  const engine = yield* toolkitFromEngine(["state::get"]);
  const read = yield* ask(engine, at, ungated);
  check(
    "engine tool reads the key the script set (ungated)",
    read.isFailure === false && read.encoded === "hello from state"
  );
  const refused = yield* ask(engine, { scope: at.scope }, ungated);
  check(
    "engine tool returns the callee's refusal of bad parameters",
    refused.isFailure === true &&
      JSON.stringify(refused.encoded).includes('"_tag":"CallFailed"')
  );
  const gated = yield* ask(engine, at, hooks);
  check(
    "the engine's pre-call hooks decide state::get for a model, as for a harness agent",
    gated.isFailure === true
      ? JSON.stringify(gated.encoded).includes('"code":"denied"')
      : gated.encoded === "hello from state"
  );
}).pipe(
  Effect.ensuring(
    Effect.gen(function* cleanUp() {
      yield* Effect.ignore(call(stateTake, at));
      const left = yield* Effect.orElseSucceed(
        call(stateGet, at),
        () => "unreadable"
      );
      check(`state key ${at.scope}/${at.key} deleted`, left === null);
    })
  )
);

const worker = layer({
  description: "Proves iii-effect-adapters/tools on an engine.",
  name: `signalbox-live-tools-${process.pid}`,
  version: "0.0.0-live",
});

const exit = await Effect.runPromiseExit(
  program.pipe(
    Effect.provide(serve(forecastLive).pipe(Layer.provideMerge(worker)))
  )
);
if (exit._tag === "Failure") {
  console.error(String(exit.cause));
  failures += 1;
}
console.log(
  failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`
);
process.exit(failures === 0 ? 0 : 1);
