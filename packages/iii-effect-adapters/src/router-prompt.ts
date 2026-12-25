// An `effect/ai` prompt as the router's messages, and the router's answer as `effect/ai` response
// parts. Pure: no call leaves this module.
import { Effect, Predicate } from "effect";
import { AiError, Prompt, Tool } from "effect/ai";
import type { LanguageModel, Response } from "effect/ai";
import { Base64 } from "effect/encoding";

import { given } from "./router-wire.ts";
import type {
  AssistantMessage,
  Block,
  RouterUsage,
  Turn,
} from "./router-wire.ts";

type Message = typeof AssistantMessage.Type;
type TurnInput = typeof Turn.Type;

// The codec of iii's provider workers (llm-router `provider_scaffold/names.rs`): a function id is
// offered to the model with `::` written as `__`, and its calls come back as the id.
export const functionIdOf = (toolName: string) =>
  toolName.replaceAll("__", "::");
export const toolNameOf = (functionId: string) =>
  functionId.replaceAll("::", "__");

const fieldOf = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;

const stringOf = (value: unknown) =>
  typeof value === "string" ? value : undefined;

/**
 * What a reasoning part keeps for the next turn, as `metadata.iii` on the response and `options.iii`
 * on the prompt: the provider's signature, or the redacted payload, and the provider that wrote it.
 * Claude refuses a tool loop with thinking on unless its signed thinking comes back as it was.
 */
const reasoningOf = (options: unknown) => {
  const iii = fieldOf(options, "iii");
  return {
    provider: stringOf(fieldOf(iii, "provider")),
    redacted: stringOf(fieldOf(iii, "redacted")),
    signature: stringOf(fieldOf(iii, "signature")),
  };
};

const invalidInput = (description: string) =>
  AiError.make({
    method: "prepareMessages",
    module: "IiiLanguageModel",
    reason: new AiError.InvalidUserInputError({ description }),
  });

const DATA_URL = /^data:[^;,]*;base64,/u;

const imageBlock = (part: Prompt.FilePart) => {
  if (!part.mediaType.startsWith("image/")) {
    return Effect.fail(
      invalidInput(
        `the router takes images only; a ${part.mediaType} file cannot be sent`
      )
    );
  }
  if (part.data instanceof URL || /^https?:/u.test(String(part.data))) {
    return Effect.fail(
      invalidInput("the router takes image bytes, not a URL: fetch it first")
    );
  }
  const data =
    part.data instanceof Uint8Array
      ? Base64.encode(part.data)
      : part.data.replace(DATA_URL, "");
  const mime = part.mediaType === "image/*" ? "image/png" : part.mediaType;
  return Effect.succeed({ data, mime, type: "image" });
};

const resultText = (part: Prompt.ToolResultPart) => {
  if (part.modelOutput !== undefined) {
    return Prompt.toolModelOutputToText(part.modelOutput);
  }
  return typeof part.result === "string"
    ? part.result
    : JSON.stringify(part.result ?? null);
};

const reasoningBlock = (part: Prompt.ReasoningPart) => {
  const kept = reasoningOf(part.options);
  const block =
    kept.redacted === undefined
      ? {
          text: part.text,
          type: "thinking",
          ...(kept.signature === undefined
            ? {}
            : { signature: kept.signature }),
        }
      : { data: kept.redacted, type: "redacted_thinking" };
  return { block, provider: kept.provider };
};

/** An assistant message of the prompt as the router's, or nothing when it has no content to send. */
const assistantMessage = (
  message: Prompt.AssistantMessage,
  model: string,
  now: number
) => {
  const content: unknown[] = [];
  let calls = false;
  let provider = "";
  for (const part of message.content) {
    if (part.type === "text") {
      content.push({ text: part.text, type: "text" });
    } else if (part.type === "reasoning") {
      const kept = reasoningBlock(part);
      provider = kept.provider ?? provider;
      content.push(kept.block);
    } else if (part.type === "tool-call" && !part.providerExecuted) {
      calls = true;
      content.push({
        arguments: part.params ?? {},
        function_id: functionIdOf(part.name),
        id: part.id,
        type: "function_call",
      });
    }
  }
  return content.length === 0
    ? undefined
    : {
        content,
        model,
        provider,
        role: "assistant",
        stop_reason: calls ? "function_call" : "end",
        timestamp: now,
      };
};

/** The prompt's system messages, joined, and the rest as the router's messages. */
export const toMessages = Effect.fnUntraced(function* toMessages(
  prompt: Prompt.Prompt,
  model: string,
  now: number
) {
  const system: string[] = [];
  const messages: unknown[] = [];
  for (const message of prompt.content) {
    switch (message.role) {
      case "system": {
        system.push(message.content);
        break;
      }
      case "user": {
        const content: unknown[] = [];
        for (const part of message.content) {
          content.push(
            part.type === "text"
              ? { text: part.text, type: "text" }
              : yield* imageBlock(part)
          );
        }
        messages.push({ content, role: "user", timestamp: now });
        break;
      }
      case "assistant": {
        const mapped = assistantMessage(message, model, now);
        if (mapped !== undefined) {
          messages.push(mapped);
        }
        break;
      }
      case "tool": {
        for (const part of message.content) {
          if (part.type === "tool-result") {
            messages.push({
              content: [{ text: resultText(part), type: "text" }],
              details: part.result ?? null,
              function_call_id: part.id,
              function_id: functionIdOf(part.name),
              is_error: part.isFailure,
              role: "function_result",
              timestamp: now,
            });
          }
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  return { messages, system };
});

/** The tools as the router's `AgentFunction`s: named by function id, schemas as the tool has them. */
export const toTools = (tools: readonly Tool.Any[]): TurnInput["tools"] =>
  tools.map((tool) => ({
    description: Tool.getDescription(tool) ?? String(tool.name),
    name: functionIdOf(String(tool.name)),
    parameters: Tool.getJsonSchema(tool),
  }));

/**
 * The `tool_choice` to send, or a refusal. A stock router has no such field, so only `auto` and
 * `none` (tools left out) can be honoured there; `oneOf` arrives with the tools already narrowed.
 */
export const toolChoiceFor = (
  choice: LanguageModel.ProviderOptions["toolChoice"],
  routerTakesIt: boolean
): Effect.Effect<
  { readonly send: unknown; readonly omitTools: boolean },
  AiError.AiError
> => {
  if (choice === "auto") {
    return Effect.succeed({ omitTools: false, send: undefined });
  }
  if (choice === "none") {
    return Effect.succeed(
      routerTakesIt
        ? { omitTools: false, send: "none" }
        : { omitTools: true, send: undefined }
    );
  }
  let send: unknown;
  if (choice === "required") {
    send = "required";
  } else if ("tool" in choice) {
    send = { function_id: functionIdOf(String(choice.tool)) };
  } else if (choice.mode === "required") {
    send = "required";
  }
  if (send === undefined) {
    return Effect.succeed({ omitTools: false, send: undefined });
  }
  if (routerTakesIt) {
    return Effect.succeed({ omitTools: false, send });
  }
  return Effect.fail(
    AiError.make({
      method: "prepareTools",
      module: "IiiLanguageModel",
      reason: new AiError.InvalidRequestError({
        description:
          "this engine's llm-router has no tool_choice, so a required or named tool cannot be forced; use toolChoice auto, or a provider package against the engine's own front door with this worker's own client key (never a vendor's key)",
        parameter: "toolChoice",
      }),
    })
  );
};

/** Every input token of a turn: the router counts the ones that missed the cache apart from the cached. */
const totalInputOf = (usage: typeof RouterUsage.Type | null | undefined) => {
  const counts = [usage?.input, usage?.cache_read, usage?.cache_write].filter(
    Predicate.isNotUndefined
  );
  return counts.length === 0
    ? undefined
    : counts.reduce((total, count) => total + count, 0);
};

export const usageOf = (
  usage: typeof RouterUsage.Type | null | undefined
): typeof Response.Usage.Encoded => ({
  inputTokens: {
    cacheRead: usage?.cache_read,
    cacheWrite: usage?.cache_write,
    total: totalInputOf(usage),
    uncached: usage?.input,
  },
  outputTokens: {
    reasoning: usage?.reasoning,
    text:
      usage?.output === undefined
        ? undefined
        : usage.output - (usage.reasoning ?? 0),
    total: usage?.output,
  },
});

/** What the provider said when it refused or filtered the answer; the router reports it as `end`. */
const FILTERED = new Set(["refusal", "content_filter"]);

export const finishReasonOf = (
  message: Pick<Message, "native_stop_reason" | "stop_reason">,
  calledTools: boolean
): Response.FinishReason => {
  if (FILTERED.has(message.native_stop_reason ?? "")) {
    return "content-filter";
  }
  switch (message.stop_reason) {
    case "end": {
      return calledTools ? "tool-calls" : "stop";
    }
    case "function_call": {
      return "tool-calls";
    }
    case "length": {
      return "length";
    }
    case "error": {
      return "error";
    }
    default: {
      return "other";
    }
  }
};

/** What the router said beside the answer, on the finish part as `metadata.iii`. */
export const finishMetadata = (message: Message) => ({
  iii: {
    model: message.model,
    provider: message.provider,
    ...(Predicate.isNotNullish(message.usage?.cost_usd)
      ? { costUsd: message.usage.cost_usd }
      : {}),
    ...(message.warnings && message.warnings.length > 0
      ? { warnings: [...message.warnings] }
      : {}),
  },
});

const FENCE = /^\s*```(?:json)?\s*\n?(?<body>[\s\S]*?)\n?\s*```\s*$/u;

/** A JSON answer a model wrapped in a code fence, unwrapped. */
export const unfenced = (text: string) =>
  FENCE.exec(text)?.groups?.body ?? text;

/** `metadata.iii` of a reasoning part: who wrote it, and its signature when it has one. */
export const reasoningMetadata = (
  provider: string,
  signature: string | undefined
) => (signature === undefined ? { provider } : { provider, signature });

/**
 * A call id for a call the provider gave none (or an empty one): its turn and its place, so two
 * calls of one function keep their own results and no id repeats across a conversation. Short and
 * `[A-Za-z0-9_]` only, as every provider takes (OpenAI's limit is 40 characters).
 */
export const callId = (turn: string, place: number) =>
  `call_${turn.replaceAll(/[^A-Za-z0-9]/gu, "").slice(0, 12)}_${place}`;

/** One content block as response parts. */
export const blockParts = (
  block: typeof Block.Type,
  unwrapJson: boolean,
  provider: string,
  place: { readonly turn: string; readonly index: number }
): Response.PartEncoded[] => {
  if (block.type === "text" && block.text !== undefined) {
    return [
      { text: unwrapJson ? unfenced(block.text) : block.text, type: "text" },
    ];
  }
  if (block.type === "thinking" && block.text !== undefined) {
    return [
      {
        metadata: { iii: reasoningMetadata(provider, block.signature) },
        text: block.text,
        type: "reasoning",
      },
    ];
  }
  const redacted = stringOf(block.data);
  if (block.type === "redacted_thinking" && redacted !== undefined) {
    return [
      {
        metadata: { iii: { provider, redacted } },
        text: "",
        type: "reasoning",
      },
    ];
  }
  if (block.type === "function_call" && block.function_id !== undefined) {
    return [
      {
        id: given(block.id) ? block.id : callId(place.turn, place.index),
        name: toolNameOf(block.function_id),
        params: block.arguments ?? {},
        type: "tool-call",
      },
    ];
  }
  return [];
};

/** The instruction that stands in for `response_format` on a model the router cannot constrain. */
export const jsonInstruction = (name: string, schema: unknown) =>
  `Answer with one JSON value named ${name} and nothing else: no prose, no code fence. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
