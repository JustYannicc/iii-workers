// iii's `llm-router` as this package's model adapters see it: its functions as contracts, the
// parts of its wire format they read, and its failures as `effect/ai` errors. The router's own
// schemas are larger; fields are kept loose where it promises to add more.
import { DateTime, Duration, Option, Predicate, Schema } from "effect";
import { AiError } from "effect/ai";
import { defineFunction } from "iii-effect/contract";
import type { CallFailed } from "iii-effect/contract";

import { IIIOutputStream, IIIStream } from "./stream.ts";

/** The router's budget for one turn (`stream_timeout_ms`), plus room for its answer. */
export const TURN_TIMEOUT = Duration.seconds(1520);
/** The router's budget for one transcription (300 s), plus room for its answer. */
export const TRANSCRIBE_TIMEOUT = Duration.seconds(310);
/** The router's budget for one embedding call (30 s), plus room for its answer. */
export const EMBED_TIMEOUT = Duration.seconds(35);

const Finite = Schema.optionalKey(Schema.Finite);

export const RouterUsage = Schema.Struct({
  cache_read: Finite,
  cache_write: Finite,
  cost_usd: Finite,
  input: Finite,
  output: Finite,
  reasoning: Finite,
});

/** A content block. Loose: the router forwards block types it does not know. */
export const Block = Schema.StructWithRest(
  Schema.Struct({
    arguments: Schema.optionalKey(Schema.Unknown),
    function_id: Schema.optionalKey(Schema.String),
    id: Schema.optionalKey(Schema.String),
    signature: Schema.optionalKey(Schema.String),
    text: Schema.optionalKey(Schema.String),
    type: Schema.String,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);

const ErrorDetails = Schema.Struct({
  resets_at_ms: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  usage_limit: Schema.optionalKey(Schema.Boolean),
  window: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** The assistant message of a turn: `done`'s, `error`'s, or `router::complete`'s answer. */
export const AssistantMessage = Schema.Struct({
  content: Schema.Array(Block),
  error_details: Schema.optionalKey(Schema.NullOr(ErrorDetails)),
  error_kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error_message: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model: Schema.String,
  /** The provider's own stop reason: `refusal` (Anthropic) and `content_filter` (OpenAI) end as `end`. */
  native_stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  provider: Schema.String,
  stop_reason: Schema.String,
  timestamp: Schema.optionalKey(Schema.Finite),
  usage: Schema.optionalKey(Schema.NullOr(RouterUsage)),
  warnings: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});

/** One frame of a streamed turn (`AssistantMessageEvent`). */
export const Frame = Schema.Struct({
  delta: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(AssistantMessage),
  id: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(AssistantMessage),
  partial: Schema.optionalKey(Schema.NullOr(AssistantMessage)),
  stop_reason: Schema.optionalKey(Schema.String),
  type: Schema.String,
  usage: Schema.optionalKey(RouterUsage),
});

/** What `router::chat` and `router::complete` both take (`ChatCall`). Messages are built here. */
const turnFields = {
  max_output_tokens: Schema.optionalKey(Schema.Int),
  messages: Schema.Array(Schema.Unknown),
  metadata: Schema.optionalKey(Schema.Unknown),
  model: Schema.String,
  provider: Schema.optionalKey(Schema.String),
  provider_options: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown)
  ),
  request_id: Schema.optionalKey(Schema.String),
  response_format: Schema.optionalKey(
    Schema.Struct({
      schema: Schema.optionalKey(Schema.Unknown),
      type: Schema.Literal("json"),
    })
  ),
  retry_max: Schema.optionalKey(Schema.Int),
  session_id: Schema.optionalKey(Schema.String),
  system_prompt: Schema.optionalKey(Schema.String),
  thinking_level: Schema.optionalKey(Schema.String),
  // Not in the stock router's request yet; sent only to a router whose schema has it.
  tool_choice: Schema.optionalKey(Schema.Unknown),
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        description: Schema.String,
        name: Schema.String,
        parameters: Schema.Unknown,
      })
    )
  ),
};
export const Turn = Schema.Struct(turnFields);

export const complete = defineFunction({
  description: "Run one model turn and return the final assistant message.",
  id: "router::complete",
  input: Turn,
  output: Schema.Struct({
    message: AssistantMessage,
    model: Schema.String,
    provider: Schema.String,
    retried_usage: Schema.optionalKey(Schema.NullOr(RouterUsage)),
    usage: Schema.optionalKey(Schema.NullOr(RouterUsage)),
  }),
});

const ErrorShape = Schema.Struct({
  code: Schema.String,
  error_details: Schema.optionalKey(Schema.NullOr(ErrorDetails)),
  kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.String,
  retryable: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});

export const chat = defineFunction({
  description: "Stream one model turn into the caller's stream.",
  id: "router::chat",
  input: Schema.Struct({ ...turnFields, writer_ref: IIIOutputStream }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(ErrorShape)),
    model: Schema.String,
    ok: Schema.Boolean,
    provider: Schema.String,
    stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
    usage: Schema.optionalKey(Schema.NullOr(RouterUsage)),
  }),
});

export const abort = defineFunction({
  description: "Cancel a running turn by its request id.",
  id: "router::abort",
  input: Schema.Struct({ request_id: Schema.String }),
  output: Schema.Struct({ aborted: Schema.Boolean }),
});

/** An engine pipe: the router writes into `writer`, this worker reads `reader`. */
export const createChannel = defineFunction({
  description: "Create a streaming channel pair.",
  id: "engine::channels::create",
  input: Schema.Struct({}),
  output: Schema.Struct({ reader: IIIStream, writer: IIIOutputStream }),
});

/** Which provider serves a model: the router's own routing, read-only. */
export const route = defineFunction({
  description: "Preview which provider serves a model.",
  id: "router::route",
  input: Schema.Struct({ model: Schema.String }),
  output: Schema.Struct({ provider: Schema.String }),
});

export const getModel = defineFunction({
  description: "One model of the router's catalog, or null.",
  id: "router::models::get",
  input: Schema.Struct({ id: Schema.String, provider: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      model: Schema.Struct({
        id: Schema.String,
        provider: Schema.String,
        supports_structured_output: Schema.optionalKey(
          Schema.NullOr(Schema.Boolean)
        ),
        supports_tools: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      }),
    })
  ),
});

export const embed = defineFunction({
  description: "Embed texts with the router's embedding provider.",
  id: "router::embed",
  input: Schema.Struct({
    input: Schema.Array(Schema.String),
    model: Schema.optionalKey(Schema.String),
    provider: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    embeddings: Schema.Array(Schema.Array(Schema.Finite)),
    model: Schema.String,
    provider: Schema.String,
  }),
});

export const transcribe = defineFunction({
  description: "Speech to text through the router.",
  id: "router::transcribe",
  input: Schema.Struct({
    audio_base64: Schema.String,
    language: Schema.optionalKey(Schema.String),
    mime: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    prompt: Schema.optionalKey(Schema.String),
    provider: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    duration_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    language: Schema.optionalKey(Schema.NullOr(Schema.String)),
    model: Schema.String,
    provider: Schema.String,
    segments: Schema.optionalKey(
      Schema.NullOr(
        Schema.Array(
          // The router's `TranscriptSegment`: times are optional.
          Schema.Struct({
            end_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
            start_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
            text: Schema.String,
          })
        )
      )
    ),
    text: Schema.String,
  }),
});

/** What the engine says a function's request looks like: enough to see a field the router added. */
export const describe = defineFunction({
  description: "Describe functions: their schemas, owner and observers.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        request_schema: Schema.optionalKey(Schema.Unknown),
      })
    ),
  }),
});

/** Whether the router's `router::complete` takes `tool_choice`: a router with the field added. */
export const acceptsToolChoice = (requestSchema: unknown): boolean =>
  Predicate.isObject(requestSchema) &&
  Predicate.isObject(requestSchema.properties) &&
  "tool_choice" in requestSchema.properties;

// ---------------------------------------------------------------------------------------------
// Failures

/** A string that holds something: not absent, not null, not empty. */
export const given = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0;

/** A router failure as the router names it: its kind, its code when it gave one, and its text. */
export interface RouterFailure {
  readonly kind: string | undefined;
  readonly code: string | undefined;
  readonly message: string;
  readonly details?: typeof ErrorDetails.Type | null | undefined;
}

/**
 * What a gateway in front of a provider says when the limit of every account is used up: JSON in
 * the message, beside `rate_limited` and without `error_details`.
 */
const Cooldown = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      last_upstream_error: Schema.String,
      reset_seconds: Schema.optionalKey(Schema.Unknown),
    }),
  })
);
/** The longest window of a usage limit is a week. More is a mistake. */
const LONGEST_RESET_SECONDS = 8 * 24 * 60 * 60;

const usedUp = (message: string) => {
  const found = Option.getOrUndefined(
    Schema.decodeUnknownOption(Cooldown)(message)
  )?.error;
  if (
    found === undefined ||
    !found.last_upstream_error.startsWith("usage_limit_reached")
  ) {
    return;
  }
  const seconds = found.reset_seconds;
  return new AiError.QuotaExhaustedError(
    Predicate.isNumber(seconds) &&
      seconds > 0 &&
      seconds <= LONGEST_RESET_SECONDS
      ? {
          resetAt: DateTime.fromDateUnsafe(
            new Date(Date.now() + seconds * 1000)
          ),
        }
      : {}
  );
};

const reasonOf = (failure: RouterFailure): AiError.AiErrorReason => {
  const description = given(failure.code)
    ? `${failure.code}: ${failure.message}`
    : failure.message;
  const details = failure.details ?? undefined;
  if (details?.usage_limit === true) {
    // A number that is no date must not hide the refusal itself.
    const resetAt = Option.getOrUndefined(
      DateTime.make(details.resets_at_ms ?? Number.NaN)
    );
    return new AiError.QuotaExhaustedError(
      resetAt === undefined ? {} : { resetAt: DateTime.toUtc(resetAt) }
    );
  }
  switch (failure.kind ?? kindOfCode(failure.code) ?? "") {
    case "rate_limited": {
      return usedUp(failure.message) ?? new AiError.RateLimitError({});
    }
    case "auth_expired": {
      return new AiError.AuthenticationError({
        description,
        kind: "ExpiredKey",
      });
    }
    case "transient": {
      return new AiError.InternalProviderError({ description });
    }
    case "context_overflow":
    case "invalid_request": {
      return new AiError.InvalidRequestError({ description });
    }
    case "not_configured": {
      return new AiError.AuthenticationError({
        description,
        kind: "MissingKey",
      });
    }
    default: {
      return new AiError.UnknownError({ description });
    }
  }
};

// Pre-dispatch failures carry a code and no kind.
const kindOfCode = (code: string | undefined): string | undefined => {
  switch (code ?? "") {
    case "router/provider_rate_limited":
    case "router/capacity_exceeded": {
      return "rate_limited";
    }
    case "router/provider_auth_expired": {
      return "auth_expired";
    }
    case "router/provider_unavailable":
    case "router/provider_transient":
    case "router/stream_idle_timeout":
    case "router/stream_incomplete":
    case "router/stream_setup_failed": {
      return "transient";
    }
    case "router/context_overflow":
    case "router/invalid_request":
    case "router/structured_output_unsupported":
    case "router/no_provider_for_model":
    case "router/unknown_provider":
    case "router/ambiguous_model":
    case "router/provider_rejected":
    case "provider/invalid_request": {
      return "invalid_request";
    }
    case "router/not_configured": {
      return "not_configured";
    }
    default: {
      return undefined;
    }
  }
};

/** A router failure as an `effect/ai` error. */
export const aiError = (method: string, failure: RouterFailure) =>
  AiError.make({
    method,
    module: "IiiLanguageModel",
    reason: reasonOf(failure),
  });

const ROUTER_CODE = /(?:router|provider)\/[a-z_]+/u;

/**
 * A failed call to the router: its code when the message names one; a missing router function
 * as a configuration error, never retried; else a network failure.
 */
export const fromCallFailed = (method: string, error: CallFailed) => {
  if (error.code === "function_not_found") {
    return AiError.make({
      method,
      module: "IiiLanguageModel",
      reason: new AiError.InvalidRequestError({
        description: `${error.functionId} is not on this engine: run iii's llm-router (and a provider behind it) before calling a model`,
      }),
    });
  }
  const code = Option.fromNullishOr(
    ROUTER_CODE.exec(error.code)?.[0] ?? ROUTER_CODE.exec(error.message)?.[0]
  );
  if (Option.isSome(code)) {
    return aiError(method, {
      code: code.value,
      kind: undefined,
      message: error.message,
    });
  }
  return AiError.make({
    method,
    module: "IiiLanguageModel",
    reason: new AiError.NetworkError({
      description: `${error.code}: ${error.message}`,
      method: "call",
      reason: "TransportError",
      url: `iii://${error.functionId}`,
    }),
  });
};
