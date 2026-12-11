// Proof on the engine in III_URL, with OpenTelemetry on: a provider package built by
// `front-door.ts` sends its client key to the front door as a bearer header, and the key reaches
// no span of the engine's trace. The front door is a local stand-in, and `secrets::resolve` a
// stand-in in a child process that keeps its payloads out of traces, as iii's secrets worker does,
// so run it on a scratch engine with no secrets worker. Leaves nothing behind: both workers leave
// with their processes. Exits non-zero on a failed check.
//   III_URL=<scratch engine> pnpm --filter iii-effect-adapters live live/front-door.ts
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";

import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import { Effect, Layer, Option, Schedule, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { call, defineFunction, implement, layer, serve } from "iii-effect";

import * as FrontDoor from "../src/front-door.ts";

const KEY = `sk-trace-probe-${process.pid}-9c1e`;
const REF = "secret://FRONT_DOOR_PROBE_KEY";
const NAME = `front-door-probe-${process.pid}`;

const resolve = defineFunction({
  description: "Stand-in for iii's secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

// The child: a stand-in secrets worker that answers with the key.
if (process.argv[2] === "--secrets") {
  const key = process.env.PROBE_KEY ?? "";
  const resolveLive = implement(resolve, () =>
    Effect.succeed({ name: "FRONT_DOOR_PROBE_KEY", value: key })
  );
  await Effect.runPromise(
    Layer.launch(
      serve(resolveLive).pipe(
        Layer.provide(
          layer({
            description: "Stand-in for iii's secrets worker.",
            name: `${NAME}-secrets`,
            version: "0.0.0",
          })
        )
      )
    )
  );
}

const summarise = defineFunction({
  description:
    "Asks a model behind the front door, and says which trace it ran in.",
  id: `${NAME}::summarise`,
  input: Schema.Struct({}),
  output: Schema.Struct({ summary: Schema.String, traceId: Schema.String }),
});
const tracesTree = defineFunction({
  description: "The span tree of one trace.",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Struct({ roots: Schema.Array(Schema.Json) }),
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

// The stand-in front door: it answers like a chat completions endpoint and keeps what it got.
let authorization = "";
const door = createServer((request, response) => {
  authorization = request.headers.authorization ?? "";
  request.resume();
  request.on("end", () => {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            index: 0,
            message: { content: "short", role: "assistant" },
          },
        ],
        created: 1,
        id: "r1",
        model: "m-1",
        object: "chat.completion",
        usage: { completion_tokens: 1, prompt_tokens: 3, total_tokens: 4 },
      })
    );
  });
});
door.listen(0, "127.0.0.1");
await once(door, "listening");
const address = door.address();
const port = address !== null && typeof address === "object" ? address.port : 0;
process.env[FrontDoor.URL_VARIABLE] = `http://127.0.0.1:${port}/v1`;
process.env[FrontDoor.KEY_VARIABLE] = REF;

const secrets = spawn(process.execPath, [process.argv[1] ?? "", "--secrets"], {
  env: { ...process.env, III_DISABLE_TRACE_PAYLOADS: "1", PROBE_KEY: KEY },
  stdio: "inherit",
});

const model = OpenAiLanguageModel.layer({ model: "m-1" }).pipe(
  Layer.provide(
    FrontDoor.layer((front) =>
      OpenAiClient.layer({ apiKey: front.key, apiUrl: front.url })
    )
  ),
  Layer.provide(FetchHttpClient.layer)
);
const summariseLive = implement(summarise, () =>
  Effect.gen(function* summariseHandler() {
    const response = yield* LanguageModel.generateText({
      prompt: "Summarise.",
    }).pipe(Effect.provide(model));
    const { traceId } = yield* Effect.currentSpan;
    return { summary: response.text, traceId };
  }).pipe(Effect.orDie)
);

const Children = Schema.Struct({ children: Schema.Array(Schema.Unknown) });
const Node = Schema.Struct({
  attributes: Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])),
  name: Schema.String,
});
/** A span's own name and attributes, without its children. */
const own = (span: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Node)(span));
const spansOf = (nodes: readonly unknown[]): readonly unknown[] =>
  nodes.flatMap((node) => [
    node,
    ...spansOf(
      Option.match(Schema.decodeUnknownOption(Children)(node), {
        onNone: () => [],
        onSome: (decoded) => decoded.children,
      })
    ),
  ]);

const program = Effect.gen(function* liveFrontDoor() {
  // Ask until both workers' functions are registered.
  const { summary, traceId } = yield* call(summarise, {}).pipe(
    Effect.retry({ schedule: Schedule.spaced("300 millis"), times: 30 })
  );
  check("the model behind the front door answered", summary === "short");
  check(
    "the key reached the front door as the bearer header",
    authorization === `Bearer ${KEY}`
  );
  const spans = yield* call(tracesTree, { trace_id: traceId }).pipe(
    Effect.map(({ roots }) => spansOf(roots)),
    Effect.filterOrFail((found) =>
      found.some((span) =>
        JSON.stringify(own(span)?.attributes ?? []).includes("chat/completions")
      )
    ),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 })
  );
  const request = spans
    .map(own)
    .find((span) =>
      JSON.stringify(span?.attributes ?? []).includes("chat/completions")
    );
  console.log(`trace ${traceId}: ${spans.length} spans`);
  console.log(`the request's own span: ${JSON.stringify(request)}`);
  check(
    "the request to the front door is a span of the trace",
    request !== undefined
  );
  check(
    "no span carries the key, the bearer header or an authorization attribute",
    !spans.some((span) => {
      const json = JSON.stringify(own(span) ?? span);
      return json.includes(KEY) || /authorization/iu.test(json);
    })
  );
});

await Effect.runPromise(
  program.pipe(
    Effect.provide(
      serve(summariseLive).pipe(
        Layer.provideMerge(
          layer({
            description: "Asks a model behind the front door.",
            name: NAME,
            version: "0.0.0",
          })
        )
      )
    ),
    Effect.ensuring(
      Effect.sync(() => {
        secrets.kill();
        door.close();
      })
    )
  )
);
process.exit(failures === 0 ? 0 : 1);
