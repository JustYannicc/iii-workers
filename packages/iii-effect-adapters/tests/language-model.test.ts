// The router provider against a stand-in router on a worker with no engine: what it sends to
// `router::complete`, and how it reads the answer, the frames of a stream and the failures.
import assert from "node:assert/strict";
import { Writable } from "node:stream";

import {
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Schema,
  Stream,
  Tracer,
} from "effect";
import {
  Chat,
  EmbeddingModel,
  LanguageModel,
  Tool,
  Toolkit,
  TranscriptionModel,
} from "effect/ai";
import { CallFailed } from "iii-effect";
import { InputStream, OutputStream } from "iii-sdk";
import { test } from "vitest";

import * as IiiLanguageModel from "../src/language-model.ts";
import { embeddingLayer, transcriptionLayer } from "../src/media-models.ts";
import { Frame } from "../src/router-wire.ts";
import { testWorker } from "./support/test-worker.ts";

const asRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);
const records = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
);
const strings = Schema.decodeUnknownSync(Schema.Array(Schema.String));

interface Router {
  /** The catalog's `supports_structured_output` for every model. */
  readonly structured?: boolean;
  /** Whether `router::complete`'s request schema lists `tool_choice`. */
  readonly toolChoice?: boolean;
  /** The assistant message `router::complete` answers with. */
  readonly answer?: Record<string, unknown>;
  /** A failure for `router::complete` instead of an answer. */
  readonly refuse?: CallFailed;
}

const message = (content: unknown[], extra: Record<string, unknown> = {}) => ({
  content,
  model: "m-1",
  provider: "p",
  role: "assistant",
  stop_reason: "end",
  timestamp: 0,
  usage: {
    cache_read: 2,
    cache_write: 3,
    cost_usd: 0.001,
    input: 10,
    output: 5,
  },
  ...extra,
});

/** A worker whose router is a stand-in; `sent` collects every turn it was given. */
const standIn = (router: Router, sent: Record<string, unknown>[] = []) =>
  testWorker({
    intercept: (made, proceed) => {
      const payload = asRecord(made.payload);
      switch (made.functionId) {
        case "router::route": {
          return Effect.succeed({ candidates: ["p"], provider: "p" });
        }
        case "router::models::get": {
          return Effect.succeed({
            model: {
              id: payload.id,
              provider: "p",
              supports_structured_output: router.structured ?? true,
            },
          });
        }
        case "engine::functions::info": {
          return Effect.succeed({
            functions: [
              {
                function_id: "router::complete",
                request_schema: {
                  properties:
                    router.toolChoice === true ? { tool_choice: {} } : {},
                },
              },
            ],
          });
        }
        case "router::complete": {
          sent.push(payload);
          return router.refuse
            ? Effect.fail(router.refuse)
            : Effect.succeed({
                message:
                  router.answer ?? message([{ text: "hi", type: "text" }]),
                model: "m-1",
                provider: "p",
              });
        }
        case "router::embed": {
          sent.push(payload);
          return Effect.succeed({
            embeddings: strings(payload.input).map((text) => [text.length, 1]),
            model: "e-1",
            provider: "p",
          });
        }
        case "router::transcribe": {
          sent.push(payload);
          return Effect.succeed({
            duration_secs: 2,
            model: "s-1",
            provider: "p",
            // The router's TranscriptSegment: optional times, in seconds.
            segments: [
              { end_secs: 2, start_secs: 0, text: "hello there" },
              { text: "untimed" },
            ],
            text: "hello there",
          });
        }
        default: {
          return proceed;
        }
      }
    },
  });

const run = async <A, E>(
  effect: Effect.Effect<A, E, LanguageModel.LanguageModel>,
  router: Router,
  sent: Record<string, unknown>[] = [],
  options: Partial<IiiLanguageModel.Options> = {}
) =>
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1", ...options }).pipe(
          Layer.provide(standIn(router, sent))
        )
      )
    )
  );

const Lookup = Tool.make("weather__forecast", {
  description: "Tomorrow's weather.",
  parameters: Schema.Struct({ city: Schema.String }),
  success: Schema.Struct({ celsius: Schema.Int }),
});

test("a prompt reaches router::complete as the router's messages, its options included", async () => {
  const sent: Record<string, unknown>[] = [];
  const response = await run(
    LanguageModel.generateText({
      prompt: [
        { content: "Be brief.", role: "system" },
        {
          content: [{ text: "Weather in Lisbon?", type: "text" }],
          role: "user",
        },
        {
          content: [
            {
              id: "c1",
              name: "weather__forecast",
              params: { city: "Lisbon" },
              type: "tool-call",
            },
          ],
          role: "assistant",
        },
        {
          content: [
            {
              id: "c1",
              isFailure: false,
              name: "weather__forecast",
              result: { celsius: 7 },
              type: "tool-result",
            },
          ],
          role: "tool",
        },
      ],
    }),
    {},
    sent,
    { maxOutputTokens: 99, retryMax: 0, sessionId: "s-1", thinkingLevel: "off" }
  );
  assert.equal(response.text, "hi");
  const [turn] = sent;
  assert.partialDeepStrictEqual(turn, {
    max_output_tokens: 99,
    model: "m-1",
    retry_max: 0,
    session_id: "s-1",
    system_prompt: "Be brief.",
    thinking_level: "off",
  });
  const messages = records(turn?.messages);
  assert.deepEqual(
    messages.map((entry) => entry.role),
    ["user", "assistant", "function_result"]
  );
  assert.partialDeepStrictEqual(messages[1], {
    content: [
      {
        arguments: { city: "Lisbon" },
        function_id: "weather::forecast",
        id: "c1",
        type: "function_call",
      },
    ],
    stop_reason: "function_call",
  });
  assert.partialDeepStrictEqual(messages[2], {
    content: [{ text: '{"celsius":7}', type: "text" }],
    function_call_id: "c1",
    function_id: "weather::forecast",
    is_error: false,
  });
  assert.equal(typeof turn?.request_id, "string");
});

test("the answer's calls, text, usage and cost come back as response parts", async () => {
  const sent: Record<string, unknown>[] = [];
  const response = await run(
    LanguageModel.generateText({
      prompt: "Weather?",
      toolkit: Toolkit.make(Lookup),
    }).pipe(
      Effect.provide(
        Toolkit.make(Lookup).toLayer({
          weather__forecast: () => Effect.succeed({ celsius: 7 }),
        })
      )
    ),
    {
      answer: message(
        [
          { text: "thinking", type: "thinking" },
          {
            arguments: { city: "Porto" },
            function_id: "weather::forecast",
            id: "k1",
            type: "function_call",
          },
        ],
        { stop_reason: "function_call", warnings: ["w"] }
      ),
    },
    sent
  );
  assert.deepEqual(
    records(sent[0]?.tools).map((tool) => tool.name),
    ["weather::forecast"]
  );
  assert.equal(response.toolCalls[0]?.name, "weather__forecast");
  assert.deepEqual(response.toolResults[0]?.result, { celsius: 7 });
  assert.equal(response.reasoningText, "thinking");
  assert.equal(response.finishReason, "tool-calls");
  assert.partialDeepStrictEqual(response.usage.inputTokens, {
    cacheRead: 2,
    cacheWrite: 3,
    total: 15,
    uncached: 10,
  });
  const finish = response.content.find((part) => part.type === "finish");
  assert.partialDeepStrictEqual(finish?.metadata, {
    iii: { costUsd: 0.001, provider: "p", warnings: ["w"] },
  });
});

test("a generation is a GenAI span naming the model and provider that answered", async () => {
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  // Asked for an alias; the router answers with the model it ran ("m-1").
  await run(
    LanguageModel.generateText({ prompt: "Hi" }).pipe(
      Effect.withTracer(tracer)
    ),
    {},
    [],
    { model: "alias" }
  );
  const generation = spans.find(
    (span) => span.name === "LanguageModel.generateText"
  );
  assert.equal(generation?.attributes.get("gen_ai.response.model"), "m-1");
  assert.equal(generation?.attributes.get("gen_ai.provider.name"), "p");
});

test("withConversation sends one session_id for every turn of a conversation, over the layer's", async () => {
  const sent: Record<string, unknown>[] = [];
  await run(
    Effect.all([
      LanguageModel.generateText({ prompt: "one" }).pipe(
        IiiLanguageModel.withConversation("conv-7")
      ),
      LanguageModel.generateText({ prompt: "two" }).pipe(
        IiiLanguageModel.withConversation("conv-7")
      ),
      LanguageModel.generateText({ prompt: "other" }),
    ]),
    {},
    sent,
    { sessionId: "layer-wide" }
  );
  assert.deepEqual(
    sent.map((turn) => turn.session_id),
    ["conv-7", "conv-7", "layer-wide"]
  );
});

const Capital = Schema.Struct({ city: Schema.String });

test("an object on a model the router constrains goes as response_format", async () => {
  const sent: Record<string, unknown>[] = [];
  const response = await run(
    LanguageModel.generateObject({
      objectName: "capital",
      prompt: "France?",
      schema: Capital,
    }),
    {
      answer: message([{ text: '{"city":"Paris"}', type: "text" }]),
      structured: true,
    },
    sent
  );
  assert.deepEqual(response.value, { city: "Paris" });
  assert.partialDeepStrictEqual(sent[0], {
    response_format: {
      schema: { required: ["city"], type: "object" },
      type: "json",
    },
  });
  assert.equal(sent[0]?.system_prompt, undefined);
});

test("an object on a model it cannot constrain is asked for in the prompt, and a fence is taken off", async () => {
  const sent: Record<string, unknown>[] = [];
  const response = await run(
    LanguageModel.generateObject({
      objectName: "capital",
      prompt: "France?",
      schema: Capital,
    }),
    {
      answer: message([
        { text: '```json\n{"city":"Paris"}\n```', type: "text" },
      ]),
      structured: false,
    },
    sent
  );
  assert.deepEqual(response.value, { city: "Paris" });
  assert.equal(sent[0]?.response_format, undefined);
  assert.match(
    String(sent[0]?.system_prompt),
    /JSON value named capital.*"city"/su
  );
});

test("a forced tool fails on a stock router and is sent to a router that takes tool_choice", async () => {
  const forced = LanguageModel.generateText({
    prompt: "Weather?",
    toolChoice: { tool: "weather__forecast" },
    toolkit: Toolkit.make(Lookup),
  }).pipe(
    Effect.provide(
      Toolkit.make(Lookup).toLayer({
        weather__forecast: () => Effect.succeed({ celsius: 7 }),
      })
    )
  );
  // oxlint-disable-next-line typescript/no-unsafe-argument -- Effect 4.2.1 infers the requirements of generateText with a named toolChoice as any
  const refused = await run(Effect.flip(forced), {});
  assert.equal(refused.reason._tag, "InvalidRequestError");
  assert.match(refused.message, /no tool_choice/u);

  const sent: Record<string, unknown>[] = [];
  // oxlint-disable-next-line typescript/no-unsafe-argument -- Effect 4.2.1 infers the requirements of generateText with a named toolChoice as any
  await run(forced, { toolChoice: true }, sent);
  assert.deepEqual(sent[0]?.tool_choice, { function_id: "weather::forecast" });

  const plain: Record<string, unknown>[] = [];
  await run(
    LanguageModel.generateText({ prompt: "Hi" }),
    { toolChoice: true },
    plain
  );
  assert.equal(
    plain[0]?.tool_choice,
    undefined,
    "no tool_choice without tools"
  );

  const none: Record<string, unknown>[] = [];
  await run(
    LanguageModel.generateText({
      prompt: "Hi",
      toolChoice: "none",
      toolkit: Toolkit.make(Lookup),
    }).pipe(
      Effect.provide(
        Toolkit.make(Lookup).toLayer({
          weather__forecast: () => Effect.succeed({ celsius: 7 }),
        })
      )
    ),
    {},
    none
  );
  assert.equal(none[0]?.tools, undefined);
});

const reasonOf = async (router: Router) => {
  const failure = await run(
    Effect.flip(LanguageModel.generateText({ prompt: "Hi" })),
    router
  );
  return failure.reason;
};

test("the router's failures become AiError reasons a caller can retry on", async () => {
  const limited = await reasonOf({
    answer: message([], {
      error_kind: "rate_limited",
      error_message: "slow down",
      stop_reason: "error",
    }),
  });
  assert.equal(limited._tag, "RateLimitError");
  assert.equal(limited.isRetryable, true);
  const exhausted = await reasonOf({
    answer: message([], {
      error_details: {
        resets_at_ms: 1_800_000_000_000,
        usage_limit: true,
        window: "week",
      },
      error_kind: "rate_limited",
      stop_reason: "error",
    }),
  });
  assert.equal(exhausted._tag, "QuotaExhaustedError");
  const undated = await reasonOf({
    answer: message([], {
      error_details: { resets_at_ms: 1e17, usage_limit: true },
      error_kind: "rate_limited",
      stop_reason: "error",
    }),
  });
  assert.ok(undated._tag === "QuotaExhaustedError");
  assert.equal(undated.resetAt, undefined);
  const cooling = async (error: {
    readonly last_upstream_error: string;
    readonly reset_seconds: number | string | undefined;
  }) =>
    await reasonOf({
      answer: message([], {
        error_kind: "rate_limited",
        error_message: JSON.stringify({
          error: { code: "model_cooldown", ...error },
        }),
        stop_reason: "error",
      }),
    });
  const usedUp = "usage_limit_reached: The usage limit has been reached";
  const dated = await cooling({
    last_upstream_error: usedUp,
    reset_seconds: 107_733,
  });
  assert.ok(dated._tag === "QuotaExhaustedError" && dated.resetAt);
  const wait = DateTime.toEpochMillis(dated.resetAt) - Date.now();
  assert.ok(wait > 107_000_000 && wait <= 107_733_000, String(wait));
  for (const reset_seconds of [undefined, "soon", -5, 0, 700_000]) {
    // eslint-disable-next-line no-await-in-loop -- one odd number after the other
    const odd = await cooling({ last_upstream_error: usedUp, reset_seconds });
    assert.ok(odd._tag === "QuotaExhaustedError");
    assert.equal(odd.resetAt, undefined);
  }
  const brief = await cooling({
    last_upstream_error: "too_many_requests",
    reset_seconds: 5,
  });
  assert.equal(brief._tag, "RateLimitError");
  const unknown = await reasonOf({
    refuse: new CallFailed({
      code: "router/no_provider_for_model",
      functionId: "router::complete",
      message: "No configured provider can serve model",
    }),
  });
  assert.equal(unknown._tag, "InvalidRequestError");
  const timeout = await reasonOf({
    refuse: new CallFailed({
      code: "TIMEOUT",
      functionId: "router::complete",
      message: "timed out",
    }),
  });
  assert.equal(timeout._tag, "NetworkError");
  const noRouter = await reasonOf({
    refuse: new CallFailed({
      code: "function_not_found",
      functionId: "router::complete",
      message: "Function not found",
    }),
  });
  assert.equal(noRouter._tag, "InvalidRequestError");
  assert.equal(noRouter.isRetryable, false);
});

test("a refused or filtered answer finishes with content-filter", async () => {
  const filtered = await Promise.all(
    ["refusal", "content_filter"].map(
      async (native) =>
        await run(LanguageModel.generateText({ prompt: "Hi" }), {
          answer: message([{ text: "", type: "text" }], {
            native_stop_reason: native,
          }),
        })
    )
  );
  assert.deepEqual(
    filtered.map((response) => response.finishReason),
    ["content-filter", "content-filter"]
  );
  const plain = await run(LanguageModel.generateText({ prompt: "Hi" }), {
    answer: message([{ text: "hi", type: "text" }], {
      native_stop_reason: "end_turn",
    }),
  });
  assert.equal(plain.finishReason, "stop");
});

/** What every provider takes as a call id: Anthropic's pattern, within OpenAI's 40 characters. */
const PROVIDER_ID = /^[a-zA-Z0-9_-]{1,40}$/u;

test("calls of one function with no id or an empty one keep their own ids, sent back as given", async () => {
  const seen: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const kit = Toolkit.make(Lookup);
  const tools = kit.toLayer({
    weather__forecast: ({ city }) => {
      seen.push(city);
      return Effect.succeed({ celsius: city.length });
    },
  });
  // Two calls with no id, as a provider that omits it, and one with an empty id, as a provider
  // that parses a missing id as "".
  const answer = message(
    [
      { arguments: { city: "Lisbon" }, function_id: "weather::forecast" },
      { arguments: { city: "Porto" }, function_id: "weather::forecast" },
      { arguments: { city: "Faro" }, function_id: "weather::forecast", id: "" },
    ].map((block) => ({ ...block, type: "function_call" })),
    { stop_reason: "function_call" }
  );
  const ids = await run(
    Effect.gen(function* twoTurns() {
      const chat = yield* Chat.empty;
      const first = yield* chat.generateText({
        prompt: "Weather?",
        toolkit: kit,
      });
      yield* chat.generateText({ prompt: "And?", toolkit: kit });
      return first.toolCalls.map((part) => part.id);
    }).pipe(Effect.provide(tools)),
    { answer },
    sent
  );
  assert.equal(new Set(ids).size, 3, ids.join(", "));
  assert.ok(
    ids.every((id) => PROVIDER_ID.test(id)),
    ids.join(", ")
  );
  assert.deepEqual(seen.slice(0, 3), ["Lisbon", "Porto", "Faro"]);
  // The next turn sends each call back under its id, and each result under the same id.
  const history = records(sent[1]?.messages);
  const calls = history
    .filter((entry) => entry.role === "assistant")
    .flatMap((entry) => records(entry.content))
    .map((block) => block.id);
  const results = history
    .filter((entry) => entry.role === "function_result")
    .map((entry) => entry.function_call_id);
  assert.deepEqual(calls, ids);
  assert.deepEqual(results, ids);
});

const decodeFrame = Schema.decodeUnknownSync(Frame);
const partial = (content: unknown[]) => ({
  content,
  model: "m-1",
  provider: "p",
  stop_reason: "end",
  timestamp: 0,
});

test("a stream's frames become text, reasoning and tool-call parts, then the finish", async () => {
  const frames = [
    { partial: partial([]), type: "start" },
    { type: "ping" },
    {
      partial: partial([{ text: "", type: "thinking" }]),
      type: "thinking_start",
    },
    { delta: "hm", type: "thinking_delta" },
    {
      partial: partial([{ text: "hm", type: "thinking" }]),
      type: "thinking_end",
    },
    { partial: partial([{ text: "", type: "text" }]), type: "text_start" },
    { delta: "Hel", type: "text_delta" },
    { delta: "lo", type: "text_delta" },
    { partial: partial([{ text: "Hello", type: "text" }]), type: "text_end" },
    {
      partial: partial([
        {
          arguments: {},
          function_id: "weather::forecast",
          id: "k1",
          type: "function_call",
        },
      ]),
      type: "functioncall_start",
    },
    { delta: '{"city":', id: "k1", type: "functioncall_delta" },
    { delta: '"Porto"}', id: "k1", type: "functioncall_delta" },
    {
      partial: partial([
        {
          arguments: { city: "Porto" },
          function_id: "weather::forecast",
          id: "k1",
          type: "function_call",
        },
      ]),
      type: "functioncall_end",
    },
    { message: message([], { stop_reason: "function_call" }), type: "done" },
  ].map((frame) => decodeFrame(frame));
  const toParts = IiiLanguageModel.streamParts("r1");
  const perFrame = await Effect.runPromise(Effect.all(frames.map(toParts)));
  const parts = perFrame.flat();
  assert.deepEqual(
    parts.map((part) => part.type),
    [
      "response-metadata",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "tool-params-start",
      "tool-params-delta",
      "tool-params-delta",
      "tool-params-end",
      "tool-call",
      "finish",
    ]
  );
  assert.partialDeepStrictEqual(parts.at(-2), {
    id: "k1",
    name: "weather__forecast",
    params: { city: "Porto" },
  });
  assert.partialDeepStrictEqual(parts.at(-1), {
    reason: "tool-calls",
    usage: {
      inputTokens: { cacheRead: 2, cacheWrite: 3, total: 15, uncached: 10 },
    },
  });
  const failed = await Effect.runPromise(
    Effect.flip(
      IiiLanguageModel.streamParts("r2")(
        decodeFrame({
          error: message([], {
            error_kind: "auth_expired",
            error_message: "expired",
            stop_reason: "error",
          }),
          type: "error",
        })
      )
    )
  );
  assert.equal(failed.reason._tag, "AuthenticationError");
});

test.each([
  { input: 10, usage: { input: 10, output: 5 } },
  { input: undefined, usage: { output: 5 } },
])(
  "without cache fields the input tokens are the router's $input, complete or streamed",
  async ({ input, usage }) => {
    const answer = message([{ text: "Hi", type: "text" }], { usage });
    const response = await run(LanguageModel.generateText({ prompt: "Hi" }), {
      answer,
    });
    assert.equal(response.usage.inputTokens.total, input);
    assert.equal(response.usage.inputTokens.uncached, input);
    const streamed = await Effect.runPromise(
      IiiLanguageModel.streamParts("r1")(
        decodeFrame({ message: answer, type: "done" })
      )
    );
    assert.partialDeepStrictEqual(streamed.at(-1), {
      usage: { inputTokens: { total: input, uncached: input } },
    });
  }
);

/** A function_call block, with an id, an empty one, or none. */
const callBlock = (id: string | undefined, city: string) => ({
  arguments: city === "" ? {} : { city },
  function_id: "weather::forecast",
  ...(id === undefined ? {} : { id }),
  type: "function_call",
});

test("streamed calls with no id or an empty one keep their own ids and arguments", async () => {
  const frames = [
    { partial: partial([callBlock("", "")]), type: "functioncall_start" },
    {
      partial: partial([callBlock("", "Lisbon")]),
      type: "functioncall_end",
    },
    {
      partial: partial([callBlock("", "Lisbon"), callBlock(undefined, "")]),
      type: "functioncall_start",
    },
    {
      partial: partial([
        callBlock("", "Lisbon"),
        callBlock(undefined, "Porto"),
      ]),
      type: "functioncall_end",
    },
  ].map((frame) => decodeFrame(frame));
  const toParts = IiiLanguageModel.streamParts("r1");
  const perFrame = await Effect.runPromise(Effect.all(frames.map(toParts)));
  const calls = perFrame
    .flat()
    .filter((part) => part.type === "tool-call")
    .map((part) => [part.id, part.params]);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0]?.[0], calls[1]?.[0]);
  assert.ok(
    calls.every(([id]) => PROVIDER_ID.test(String(id))),
    calls.map(([id]) => String(id)).join(", ")
  );
  assert.deepEqual(
    calls.map((entry) => entry[1]),
    [{ city: "Lisbon" }, { city: "Porto" }]
  );
});

test("embeddings and transcription go through router::embed and router::transcribe", async () => {
  const sent: Record<string, unknown>[] = [];
  const vectors = await Effect.runPromise(
    Effect.gen(function* both() {
      const model = yield* EmbeddingModel.EmbeddingModel;
      return yield* model.embedMany(["a", "abc"]);
    }).pipe(
      Effect.provide(
        embeddingLayer({ model: "e-1" }).pipe(Layer.provide(standIn({}, sent)))
      )
    )
  );
  assert.deepEqual(
    vectors.embeddings.map((entry) => entry.vector),
    [
      [1, 1],
      [3, 1],
    ]
  );
  assert.deepEqual(sent[0], { input: ["a", "abc"], model: "e-1" });

  const heard = await Effect.runPromise(
    Effect.gen(function* listen() {
      const model = yield* TranscriptionModel.TranscriptionModel;
      return yield* model.transcribe({
        audio: { data: new Uint8Array([1, 2, 3]), mediaType: "audio/wav" },
      });
    }).pipe(
      Effect.provide(
        transcriptionLayer().pipe(Layer.provide(standIn({}, sent)))
      )
    )
  );
  assert.equal(heard.text, "hello there");
  assert.equal(heard.segments?.length, 1);
  assert.partialDeepStrictEqual(sent[1], {
    audio_base64: "AQID",
    mime: "audio/wav",
  });
});

test("a reader that stops early cancels the pipe and aborts the router's turn, once", async () => {
  const called: string[] = [];
  let cancelled = 0;
  // The router writes the start of an answer, then would go on writing: the pipe's messages
  // are these frames, then nothing until the reader cancels it. A local `InputStream` carries
  // only bytes, so the pipe is a stand-in with the two methods the adapter uses.
  const frames: unknown[] = [
    { partial: partial([]), type: "start" },
    { partial: partial([{ text: "", type: "text" }]), type: "text_start" },
    { delta: "Hel", type: "text_delta" },
    { delta: "lo", type: "text_delta" },
  ];
  const hold = Promise.withResolvers<undefined>();
  const messages = async function* messages() {
    yield* frames;
    await hold.promise;
  };
  const writing: unknown = Object.setPrototypeOf(
    {
      cancel: async () => {
        cancelled += 1;
        hold.resolve(undefined);
        await hold.promise;
      },
      messages,
    },
    InputStream.prototype
  );
  const worker = testWorker({
    intercept: (made, proceed) => {
      called.push(made.functionId);
      switch (made.functionId) {
        case "router::route": {
          return Effect.succeed({ provider: "p" });
        }
        case "router::models::get": {
          return Effect.succeed(null);
        }
        case "engine::functions::info": {
          return Effect.succeed({ functions: [] });
        }
        case "engine::channels::create": {
          return Effect.succeed({
            reader: writing,
            writer: OutputStream.to(
              new Writable({
                write: (_chunk, _encoding, done) => {
                  done();
                },
              })
            ),
          });
        }
        case "router::chat": {
          // The turn runs until it is aborted.
          return Effect.never;
        }
        case "router::abort": {
          return Effect.succeed({ aborted: true });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  const text = await Effect.runPromise(
    LanguageModel.streamText({ prompt: "Hi" }).pipe(
      Stream.filter((part) => part.type === "text-delta"),
      Stream.take(1),
      Stream.runCollect,
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1" }).pipe(Layer.provide(worker))
      )
    )
  );
  assert.deepEqual(
    text.map((part) => (part.type === "text-delta" ? part.delta : "")),
    ["Hel"]
  );
  assert.equal(cancelled, 1);
  assert.equal(called.filter((id) => id === "router::abort").length, 1);
});

test("a router that refuses a turn ends the stream with its reason, and the turn is aborted", async () => {
  const called: string[] = [];
  // A pipe whose read end yields nothing until it is cancelled: the router
  // refuses before it writes a frame.
  const silence = Promise.withResolvers<undefined>();
  const silent: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await silence.promise;
        return { done: true, value: undefined };
      },
      return: async () => {
        silence.resolve(undefined);
        await silence.promise;
        return { done: true, value: undefined };
      },
    }),
  };
  const worker = testWorker({
    intercept: (made, proceed) => {
      called.push(made.functionId);
      switch (made.functionId) {
        case "router::route": {
          return Effect.succeed({ provider: "p" });
        }
        case "router::models::get": {
          return Effect.succeed(null);
        }
        case "engine::functions::info": {
          return Effect.succeed({ functions: [] });
        }
        case "engine::channels::create": {
          return Effect.succeed({
            reader: InputStream.from(silent),
            writer: OutputStream.to(
              new Writable({
                write: (_chunk, _encoding, done) => {
                  done();
                },
              })
            ),
          });
        }
        case "router::chat": {
          return Effect.succeed({
            error: {
              code: "router/provider_rate_limited",
              kind: "rate_limited",
              message: "slow down",
              retryable: true,
            },
            model: "m-1",
            ok: false,
            provider: "p",
          });
        }
        case "router::abort": {
          return Effect.succeed({ aborted: true });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  const error = await Effect.runPromise(
    Effect.flip(
      Stream.runDrain(LanguageModel.streamText({ prompt: "Hi" }))
    ).pipe(
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1" }).pipe(Layer.provide(worker))
      )
    )
  );
  assert.equal(error.reason._tag, "RateLimitError");
  assert.ok(called.includes("router::chat"), called.join(", "));
  assert.equal(called.filter((id) => id === "router::abort").length, 1);
});

test("a streamed redacted thinking block keeps its payload for the next turn", async () => {
  const toParts = IiiLanguageModel.streamParts("r3");
  const [end] = await Effect.runPromise(
    toParts(
      decodeFrame({
        partial: partial([{ data: "opaque", type: "redacted_thinking" }]),
        type: "thinking_end",
      })
    )
  );
  assert.partialDeepStrictEqual(end, {
    metadata: { iii: { provider: "p", redacted: "opaque" } },
    type: "reasoning-end",
  });
});

test("signed and redacted thinking go back with the next turn, with the provider that wrote them", async () => {
  const sent: Record<string, unknown>[] = [];
  await run(
    Effect.gen(function* twoTurns() {
      const chat = yield* Chat.fromPrompt("Think, then answer.");
      yield* chat.generateText({ prompt: [] });
      yield* chat.generateText({ prompt: "Again." });
    }),
    {
      answer: message(
        [
          { signature: "sig-1", text: "hm", type: "thinking" },
          { data: "opaque", type: "redacted_thinking" },
          { text: "ok", type: "text" },
        ],
        { provider: "anthropic" }
      ),
    },
    sent
  );
  const [, replayed] = records(sent[1]?.messages);
  assert.partialDeepStrictEqual(replayed, {
    content: [
      { signature: "sig-1", text: "hm", type: "thinking" },
      { data: "opaque", type: "redacted_thinking" },
      { text: "ok", type: "text" },
    ],
    provider: "anthropic",
    role: "assistant",
  });
});

test("an interrupted generateText aborts the router's turn", async () => {
  const called: string[] = [];
  const started = Deferred.makeUnsafe<boolean>();
  const hanging = testWorker({
    intercept: (made, proceed) => {
      called.push(made.functionId);
      if (made.functionId === "router::complete") {
        return Deferred.succeed(started, true).pipe(
          Effect.andThen(Effect.never)
        );
      }
      if (made.functionId === "router::abort") {
        return Effect.succeed({ aborted: true });
      }
      if (made.functionId === "router::route") {
        return Effect.succeed({ provider: "p" });
      }
      return made.functionId === "router::models::get"
        ? Effect.succeed(null)
        : proceed;
    },
  });
  // Interrupted once the turn is in flight: no clock decides when.
  await Effect.runPromise(
    Effect.gen(function* interruptMidTurn() {
      const turn = yield* Effect.forkChild(
        LanguageModel.generateText({ prompt: "Hi" })
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(turn);
    }).pipe(
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1" }).pipe(Layer.provide(hanging))
      )
    )
  );
  assert.ok(called.includes("router::abort"), called.join(", "));
});

test("a capability lookup that fails is asked again next time, and a good one is kept", async () => {
  const lookups: string[] = [];
  let infoFails = 1;
  const worker = testWorker({
    intercept: (made, proceed) => {
      switch (made.functionId) {
        case "router::route": {
          return Effect.succeed({ provider: "p" });
        }
        case "router::models::get": {
          return Effect.succeed(null);
        }
        case "engine::functions::info": {
          lookups.push("info");
          if (infoFails > 0) {
            infoFails -= 1;
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: made.functionId,
                message: "slow",
              })
            );
          }
          return Effect.succeed({ functions: [] });
        }
        case "router::complete": {
          return Effect.succeed({
            message: message([{ text: "hi", type: "text" }]),
            model: "m-1",
            provider: "p",
          });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  await Effect.runPromise(
    Effect.all([
      LanguageModel.generateText({ prompt: "one" }),
      LanguageModel.generateText({ prompt: "two" }),
      LanguageModel.generateText({ prompt: "three" }),
    ]).pipe(
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1" }).pipe(Layer.provide(worker))
      )
    )
  );
  assert.deepEqual(
    lookups,
    ["info", "info"],
    "failed once, asked again, then kept"
  );
});

test("a turn the worker stops waiting for is aborted at the router", async () => {
  const called: string[] = [];
  const worker = testWorker({
    intercept: (made, proceed) => {
      called.push(made.functionId);
      switch (made.functionId) {
        case "router::route": {
          return Effect.succeed({ provider: "p" });
        }
        case "router::models::get": {
          return Effect.succeed(null);
        }
        case "engine::functions::info": {
          return Effect.succeed({ functions: [] });
        }
        case "router::complete": {
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "timed out",
            })
          );
        }
        case "router::abort": {
          return Effect.succeed({ aborted: true });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  const failure = await Effect.runPromise(
    Effect.flip(LanguageModel.generateText({ prompt: "Hi" })).pipe(
      Effect.provide(
        IiiLanguageModel.layer({ model: "m-1" }).pipe(Layer.provide(worker))
      )
    )
  );
  assert.equal(failure.reason._tag, "NetworkError");
  assert.equal(called.filter((id) => id === "router::abort").length, 1);
});
