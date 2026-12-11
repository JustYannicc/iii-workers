// Proof on the engine in III_URL with REAL models, through iii's llm-router: text, an object, a
// stream, and a tool call that runs an iii function under the engine's pre-call hooks, for each
// model named; then a fallback from a model the router does not know. About six short turns per
// model. Leaves no function behind (the worker leaves with its process).
//   III_URL=<engine> OTEL_ENABLED=false node packages/iii-effect-adapters/live/language-model.ts \
//     claude-haiku-5-5 gpt-5.6-luna
import { Effect, ExecutionPlan, Layer, Schedule, Schema, Stream } from "effect";
import { Chat, LanguageModel } from "effect/ai";
import { call, defineFunction, implement, layer, serve } from "iii-effect";

import * as IiiLanguageModel from "../src/language-model.ts";
import { preCallHooks } from "../src/tool-gate.ts";
import { toolkitFromContracts } from "../src/tools.ts";

const models = process.argv.slice(2);
if (models.length === 0) {
  console.error("usage: live/language-model.ts <model id>...");
  process.exit(2);
}

const lucky = defineFunction({
  description: "The lucky number of a person. Only this function knows it.",
  id: "signalbox-live-model::lucky-number",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ number: Schema.Int }),
});
let luckyCalls = 0;
const luckyLive = implement(lucky, () =>
  Effect.sync(() => {
    luckyCalls += 1;
    return { number: 4217 };
  })
);

const registered = defineFunction({
  description: "Describe a function.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ function_id: Schema.String }),
});

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok    " : "FAILED"} ${label}${detail ? `: ${detail}` : ""}`
  );
  if (!ok) {
    failures += 1;
  }
};

const Capital = Schema.Struct({
  city: Schema.String,
  country: Schema.String,
  population_millions: Schema.Finite,
});

const proveModel = (model: string) =>
  Effect.gen(function* proveOneModel() {
    console.log(`\n== ${model}`);
    const text = yield* LanguageModel.generateText({
      prompt: "Reply with exactly the word: pong",
    });
    check("generateText", /pong/iu.test(text.text), JSON.stringify(text.text));
    console.log(
      `  usage in=${text.usage.inputTokens.total} out=${text.usage.outputTokens.total} finish=${text.finishReason}`
    );

    const object = yield* LanguageModel.generateObject({
      objectName: "capital",
      prompt: "The capital of France, with its population in millions.",
      schema: Capital,
    });
    check(
      "generateObject decodes to the schema",
      object.value.city.toLowerCase() === "paris",
      JSON.stringify(object.value)
    );

    const arrivals: number[] = [];
    let streamed = "";
    const started = Date.now();
    yield* LanguageModel.streamText({
      prompt: "Count from 1 to 30, numbers only, separated by spaces.",
    }).pipe(
      Stream.runForEach((part) =>
        Effect.sync(() => {
          if (part.type === "text-delta") {
            arrivals.push(Date.now() - started);
            streamed += part.delta;
          }
        })
      )
    );
    const spread = (arrivals.at(-1) ?? 0) - (arrivals[0] ?? 0);
    check(
      "streamText arrives in several deltas over time",
      arrivals.length > 1 && spread > 0 && streamed.includes("30"),
      `${arrivals.length} deltas over ${spread} ms`
    );

    const kit = yield* toolkitFromContracts(lucky);
    const before = luckyCalls;
    const answer = yield* Effect.gen(function* toolTurn() {
      const chat = yield* Chat.fromPrompt([
        {
          content:
            "Use the signalbox-live-model__lucky-number tool for Ada, then say the number.",
          role: "user",
        },
      ]);
      const first = yield* chat.generateText({
        prompt: [],
        toolkit: kit.toolkit,
      });
      const [result] = first.toolResults;
      console.log(
        `  model -> tool ${first.toolCalls.map((part) => `${part.name} ${JSON.stringify(part.params)}`).join(", ")}`
      );
      console.log(`  tool -> model ${JSON.stringify(result?.encodedResult)}`);
      const second = yield* chat.generateText({
        prompt: [],
        toolkit: kit.toolkit,
      });
      return second.text;
    }).pipe(
      Effect.provide(
        Layer.provide(
          kit.handlers,
          preCallHooks({ sessionId: `signalbox-live-model/${process.pid}` })
        )
      )
    );
    check(
      "a tool call runs an iii function and the model answers from it",
      luckyCalls > before && answer.includes("4217"),
      JSON.stringify(answer)
    );
  }).pipe(
    Effect.provide(
      IiiLanguageModel.layer({
        maxOutputTokens: 300,
        model,
        thinkingLevel: "off",
      })
    )
  );

const fallback = (model: string) =>
  Effect.gen(function* fallBack() {
    console.log(`\n== fallback: an unknown model, then ${model}`);
    const plan = ExecutionPlan.make(
      {
        provide: IiiLanguageModel.layer({
          model: "no-such-model",
          retryMax: 0,
        }),
      },
      {
        provide: IiiLanguageModel.layer({
          maxOutputTokens: 50,
          model,
          thinkingLevel: "off",
        }),
      }
    );
    const text = yield* LanguageModel.generateText({
      prompt: "Reply with exactly the word: pong",
    }).pipe(Effect.withExecutionPlan(plan));
    check(
      "ExecutionPlan falls back to the next model",
      /pong/iu.test(text.text)
    );
  });

const program = Effect.gen(function* program() {
  yield* call(registered, { function_id: lucky.id }).pipe(
    Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 50 })
  );
  for (const model of models) {
    yield* proveModel(model).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          check(`${model} ran`, false, String(error));
        })
      )
    );
  }
  yield* fallback(models[0] ?? "").pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        check("fallback ran", false, String(error));
      })
    )
  );
});

const worker = layer({
  description: "Proves iii-effect-adapters/language-model on an engine.",
  name: `signalbox-live-model-${process.pid}`,
  version: "0.0.0-live",
});

const exit = await Effect.runPromiseExit(
  program.pipe(
    Effect.provide(serve(luckyLive).pipe(Layer.provideMerge(worker)))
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
