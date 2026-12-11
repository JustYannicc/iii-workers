// `effect/ai`'s `LanguageModel` on iii's `llm-router`: a worker generates through the engine, which
// picks the provider, the account and the key; the worker holds none of them.
/**
 * Built on `effect/ai`, which Effect 4.2.1 marks `@stability unstable`: its `LanguageModel`
 * shape may change in a minor release, and this module changes with it.
 *
 * @module
 */
import {
  Context,
  DateTime,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
  Stream,
} from "effect";
import { LanguageModel, Model, Tool } from "effect/ai";
import type { AiError, Response } from "effect/ai";
import { toCodecOpenAI } from "effect/ai/OpenAiStructuredOutput";
import { constUndefined } from "effect/Function";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { InputStream } from "iii-sdk";

import {
  blockParts,
  callId,
  reasoningMetadata,
  finishMetadata,
  finishReasonOf,
  jsonInstruction,
  toMessages,
  toolChoiceFor,
  toolNameOf,
  toTools,
  usageOf,
} from "./router-prompt.ts";
import {
  abort,
  acceptsToolChoice,
  aiError,
  chat,
  complete,
  createChannel,
  describe,
  Frame,
  fromCallFailed,
  getModel,
  route,
  given,
  TURN_TIMEOUT,
} from "./router-wire.ts";
import type { AssistantMessage, Turn } from "./router-wire.ts";

type Message = typeof AssistantMessage.Type;
type RouterFrame = typeof Frame.Type;
type TurnInput = typeof Turn.Type;

/** What every generation of one model sends. Only `model` is required. */
export interface Options {
  /** A model id from `router::models::list`. Make it a setting of the worker. */
  readonly model: string;
  /** Pins the provider when two serve the same id; the router's routing otherwise. */
  readonly provider?: string | undefined;
  readonly maxOutputTokens?: number | undefined;
  /** `off`, `minimal`, `low`, `medium`, `high` or `xhigh`; each provider maps it. */
  readonly thinkingLevel?: string | undefined;
  /**
   * The router's retries after the first attempt, for retryable failures before the first frame;
   * it can only lower the router's own setting. Pass `0` when `Effect.retry` or an
   * `ExecutionPlan` retries instead, so attempts are not multiplied.
   */
  readonly retryMax?: number | undefined;
  /**
   * The conversation's id when one layer serves one conversation. A layer serving many takes it
   * per conversation from `withConversation` instead, which wins.
   */
  readonly sessionId?: string | undefined;
  /** Options per provider id, as the router forwards them (`{ anthropic: { speed: "fast" } }`). */
  readonly providerOptions?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The conversation a generation belongs to, sent as the router's `session_id`: the same id for
 * every turn of one conversation keeps it on one account and one provider cache. Unset, each
 * generation is a conversation of its own (or the layer's `sessionId`).
 */
export const Conversation = Context.Reference<string | undefined>(
  "iii-effect-adapters/language-model/Conversation",
  { defaultValue: constUndefined }
);

/** Every generation in `self` belongs to conversation `id`. For a `Stream`, `Stream.provideService(Conversation, id)`. */
export const withConversation =
  (id: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(self, Conversation, id);

interface Capabilities {
  /** The router constrains output to a schema for this model; else the schema is instructed. */
  readonly structuredOutput: boolean;
  /** The router takes `tool_choice` (a router with the field added). */
  readonly toolChoice: boolean;
}

// What a layer assumes while it cannot ask: the router decides on structured output, and no
// tool_choice is sent.
const ASSUMED: Capabilities = { structuredOutput: true, toolChoice: false };

// The router's catalog entry and its request schema for one model.
const capabilitiesOf = (options: Options) =>
  Effect.all(
    {
      structuredOutput: (given(options.provider)
        ? Effect.succeed(options.provider)
        : Effect.map(call(route, { model: options.model }), (r) => r.provider)
      ).pipe(
        Effect.flatMap((provider) =>
          call(getModel, { id: options.model, provider })
        ),
        // The router refuses `response_format` for a model it knows lacks the flag.
        Effect.map(
          (found) =>
            found === null || found.model.supports_structured_output === true
        )
      ),
      toolChoice: call(describe, { function_ids: ["router::complete"] }).pipe(
        Effect.map(({ functions }) =>
          acceptsToolChoice(functions[0]?.request_schema)
        )
      ),
    },
    { concurrency: 2 }
  );

const turnFor = Effect.fnUntraced(function* turnFor(
  options: Options,
  request: LanguageModel.ProviderOptions,
  capabilities: Capabilities
) {
  const { messages, system } = yield* toMessages(
    request.prompt,
    options.model,
    Date.now()
  );
  const conversation = (yield* Conversation) ?? options.sessionId;
  const choice = yield* toolChoiceFor(
    request.toolChoice,
    capabilities.toolChoice
  );
  const format = request.responseFormat;
  let responseFormat: TurnInput["response_format"];
  if (format.type === "json") {
    const schema = Tool.getJsonSchemaFromSchema(format.schema, {
      transformer: toCodecOpenAI,
    });
    if (capabilities.structuredOutput) {
      responseFormat = { schema, type: "json" };
    } else {
      system.push(jsonInstruction(format.objectName, schema));
    }
  }
  const tools =
    request.tools.length > 0 && !choice.omitTools
      ? toTools(request.tools)
      : undefined;
  const turn: TurnInput = {
    messages,
    model: options.model,
    ...(given(options.provider) ? { provider: options.provider } : {}),
    ...(system.length > 0 ? { system_prompt: system.join("\n\n") } : {}),
    ...(tools ? { tools } : {}),
    // Only beside tools: Effect hands a generation without a toolkit `none`,
    // which a provider without tool_choice would be refused for nothing.
    ...(choice.send === undefined || tools === undefined
      ? {}
      : { tool_choice: choice.send }),
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(options.maxOutputTokens === undefined
      ? {}
      : { max_output_tokens: options.maxOutputTokens }),
    ...(given(options.thinkingLevel)
      ? { thinking_level: options.thinkingLevel }
      : {}),
    ...(options.retryMax === undefined ? {} : { retry_max: options.retryMax }),
    ...(given(conversation) ? { session_id: conversation } : {}),
    ...(options.providerOptions
      ? { provider_options: { ...options.providerOptions } }
      : {}),
  };
  return {
    instructedJson: format.type === "json" && responseFormat === undefined,
    turn,
  };
});

const failedTurn = (method: string, message: Message) =>
  aiError(method, {
    code: undefined,
    details: message.error_details,
    kind: message.error_kind ?? undefined,
    message: message.error_message ?? "the model turn failed",
  });

const timestampOf = (millis: number | undefined) =>
  DateTime.formatIso(DateTime.fromDateUnsafe(new Date(millis ?? Date.now())));

/** The parts of a finished turn. */
const partsOf = (
  requestId: string,
  message: Message,
  instructedJson: boolean
): Response.PartEncoded[] => {
  const parts: Response.PartEncoded[] = [
    {
      id: requestId,
      modelId: message.model,
      timestamp: timestampOf(message.timestamp),
      type: "response-metadata",
    },
  ];
  let calledTools = false;
  for (const [index, block] of message.content.entries()) {
    calledTools ||= block.type === "function_call";
    parts.push(
      ...blockParts(block, instructedJson, message.provider, {
        index,
        turn: requestId,
      })
    );
  }
  parts.push({
    metadata: finishMetadata(message),
    reason: finishReasonOf(message, calledTools),
    type: "finish",
    usage: usageOf(message.usage),
  });
  return parts;
};

const decodeFrame = Schema.decodeUnknownEffect(Frame);

type Parts = Effect.Effect<Response.StreamPartEncoded[], AiError.AiError>;

const parts = (...list: Response.StreamPartEncoded[]): Parts =>
  Effect.succeed(list);

const finishOf = (message: Message, calledTools: boolean) =>
  parts({
    metadata: finishMetadata(message),
    reason: finishReasonOf(message, calledTools),
    type: "finish",
    usage: usageOf(message.usage),
  });

const errorFrame = (frame: RouterFrame): Parts =>
  Effect.fail(
    frame.error === undefined
      ? aiError("streamText", {
          code: undefined,
          kind: undefined,
          message: "the turn ended with an error frame and no message",
        })
      : failedTurn("streamText", frame.error)
  );

/** The router's frames as stream parts: one active text, reasoning and call block at a time. */
export const streamParts = (requestId: string) => {
  let blocks = 0;
  let text = "";
  let reasoning = "";
  // A call with no id of its own is found again by its place in the message.
  let toolCall = { at: 0, id: "", name: "", own: false };
  let calledTools = false;
  const newId = (prefix: string) => {
    blocks += 1;
    return `${requestId}-${prefix}-${blocks}`;
  };
  const handlers: Record<string, (frame: RouterFrame) => Parts> = {
    done: (frame) =>
      frame.message === undefined
        ? parts()
        : finishOf(frame.message, calledTools),
    error: errorFrame,
    functioncall_delta: (frame) =>
      parts({
        delta: frame.delta ?? "",
        id: given(frame.id) ? frame.id : toolCall.id,
        type: "tool-params-delta",
      }),
    functioncall_end: (frame) => {
      calledTools = true;
      const block = toolCall.own
        ? frame.partial?.content.find(
            (candidate) => candidate.id === toolCall.id
          )
        : frame.partial?.content[toolCall.at];
      return parts(
        { id: toolCall.id, type: "tool-params-end" },
        {
          id: toolCall.id,
          name: toolCall.name,
          params: block?.arguments ?? {},
          type: "tool-call",
        }
      );
    },
    functioncall_start: (frame) => {
      const content = frame.partial?.content ?? [];
      const block = content.at(-1);
      const ownId = block?.id;
      const own = given(ownId);
      toolCall = {
        at: content.length - 1,
        id: given(ownId) ? ownId : callId(requestId, content.length - 1),
        name: toolNameOf(block?.function_id ?? ""),
        own,
      };
      return parts({
        id: toolCall.id,
        name: toolCall.name,
        type: "tool-params-start",
      });
    },
    start: (frame) =>
      parts({
        id: requestId,
        modelId: frame.partial?.model,
        timestamp: timestampOf(frame.partial?.timestamp),
        type: "response-metadata",
      }),
    text_delta: (frame) =>
      parts({ delta: frame.delta ?? "", id: text, type: "text-delta" }),
    text_end: () => parts({ id: text, type: "text-end" }),
    text_start: () => {
      text = newId("text");
      return parts({ id: text, type: "text-start" });
    },
    thinking_delta: (frame) =>
      parts({
        delta: frame.delta ?? "",
        id: reasoning,
        type: "reasoning-delta",
      }),
    // The signature, or a redacted block's payload, exists only on the closing
    // snapshot; it goes back with the next turn.
    thinking_end: (frame) => {
      const block = frame.partial?.content.at(-1);
      const provider = frame.partial?.provider ?? "";
      const redacted =
        block?.type === "redacted_thinking" && typeof block.data === "string"
          ? block.data
          : undefined;
      return parts({
        id: reasoning,
        metadata: {
          iii:
            redacted === undefined
              ? reasoningMetadata(provider, block?.signature)
              : { provider, redacted },
        },
        type: "reasoning-end",
      });
    },
    thinking_start: () => {
      reasoning = newId("reasoning");
      return parts({ id: reasoning, type: "reasoning-start" });
    },
  };
  // `ping`, `usage` and `stop` add nothing: the final message carries what they say.
  return (frame: RouterFrame): Parts =>
    (handlers[frame.type] ?? (() => parts()))(frame);
};

const isTerminal = (frame: RouterFrame) =>
  frame.type === "done" || frame.type === "error";

const unreadable = (cause: unknown) =>
  aiError("streamText", {
    code: undefined,
    kind: "transient",
    message: `the turn's stream broke: ${String(cause)}`,
  });

const framesOf = (reader: InputStream) =>
  Stream.fromAsyncIterable(reader.messages(), unreadable).pipe(
    Stream.mapEffect((raw) =>
      decodeFrame(raw).pipe(Effect.mapError((issue) => unreadable(issue)))
    ),
    Stream.takeUntil(isTerminal)
  );

/**
 * A `LanguageModel` over `router::complete` (generate, objects) and `router::chat` (streaming,
 * token by token through an engine pipe the worker opens).
 */
export const make = Effect.fnUntraced(function* make(options: Options) {
  const worker = yield* Effect.context<IIIWorker>();
  // Asked once per layer and kept; a lookup that fails is assumed for that generation only and
  // asked again by the next, so one engine blip does not stick for the layer's life.
  const known = yield* Ref.make(Option.none<Capabilities>());
  const capabilities = Effect.flatMap(Ref.get(known), (cached) =>
    Option.isSome(cached)
      ? Effect.succeed(cached.value)
      : capabilitiesOf(options).pipe(
          Effect.tap((found) => Ref.set(known, Option.some(found))),
          Effect.orElseSucceed(() => ASSUMED)
        )
  );

  const prepare = (request: LanguageModel.ProviderOptions) =>
    capabilities.pipe(
      Effect.flatMap((found) => turnFor(options, request, found))
    );

  const generateText = (request: LanguageModel.ProviderOptions) =>
    Effect.gen(function* generate() {
      const { instructedJson, turn } = yield* prepare(request);
      const requestId = crypto.randomUUID();
      const answer = yield* call(
        complete,
        { ...turn, request_id: requestId },
        { timeout: TURN_TIMEOUT }
      ).pipe(
        // Our wait ran out while the router may still be retrying: stop its spend too.
        Effect.tapError((failed) =>
          failed.code === "TIMEOUT"
            ? call(abort, { request_id: requestId }).pipe(Effect.ignore)
            : Effect.void
        ),
        Effect.mapError((failed) => fromCallFailed("generateText", failed)),
        // A caller that stops waiting (a timeout, an interrupted fiber) stops the turn's spend too.
        Effect.onInterrupt(() =>
          call(abort, { request_id: requestId }).pipe(Effect.ignore)
        )
      );
      request.span.attribute("gen_ai.response.model", answer.model);
      request.span.attribute("gen_ai.provider.name", answer.provider);
      if (answer.message.stop_reason === "error") {
        return yield* failedTurn("generateText", answer.message);
      }
      return partsOf(requestId, answer.message, instructedJson);
    }).pipe(Effect.provide(worker));

  const streamText = (request: LanguageModel.ProviderOptions) =>
    Stream.unwrap(
      Effect.gen(function* stream() {
        const { turn } = yield* prepare(request);
        const requestId = crypto.randomUUID();
        const pipe = yield* call(createChannel, {}).pipe(
          Effect.mapError((failed) => fromCallFailed("streamText", failed))
        );
        let finished = false;
        // The router refuses some requests before it opens the stream: its answer ends ours.
        const turnCall = yield* call(
          chat,
          { ...turn, request_id: requestId, writer_ref: pipe.writer },
          { timeout: TURN_TIMEOUT }
        ).pipe(Effect.forkScoped);
        yield* Effect.addFinalizer(() =>
          finished
            ? Effect.void
            : Effect.all(
                [
                  // A cancel the engine never answers must not hold the stream open.
                  Effect.promise(async () => {
                    await pipe.reader.cancel();
                  }).pipe(Effect.timeout("5 seconds"), Effect.ignore),
                  call(abort, { request_id: requestId }).pipe(Effect.ignore),
                ],
                { concurrency: 2, discard: true }
              )
        );
        const refused = Fiber.join(turnCall).pipe(
          Effect.mapError((failed) => fromCallFailed("streamText", failed)),
          Effect.flatMap((answer) =>
            answer.ok || Predicate.isNullish(answer.error)
              ? Effect.never
              : Effect.fail(
                  aiError("streamText", {
                    code: answer.error.code,
                    details: answer.error.error_details,
                    kind: answer.error.kind ?? undefined,
                    message: answer.error.message,
                  })
                )
          )
        );
        const toParts = streamParts(requestId);
        // A reader that stops before the last frame aborts the turn, so the model stops spending.
        return framesOf(pipe.reader).pipe(
          Stream.tap((frame) =>
            Effect.sync(() => {
              finished ||= isTerminal(frame);
            })
          ),
          Stream.interruptWhen(refused),
          Stream.mapEffect(toParts),
          Stream.flattenIterable
        );
      }).pipe(Effect.provide(worker))
    );

  return yield* LanguageModel.make({
    codecTransformer: toCodecOpenAI,
    generateText,
    streamText,
  });
});

/** `LanguageModel` for `options.model`, through the engine this worker is connected to. */
export const layer = (
  options: Options
): Layer.Layer<LanguageModel.LanguageModel, never, IIIWorker> =>
  Layer.effect(LanguageModel.LanguageModel, make(options));

/** The same as a `Model`, for `ExecutionPlan` fallbacks across models. */
export const model = (name: string, options: Omit<Options, "model"> = {}) =>
  Model.make("iii", name, layer({ ...options, model: name }));
