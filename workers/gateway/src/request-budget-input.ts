import { Option, Schema } from "effect";

import { requestFields } from "./cap-json.ts";
import { bodyLimit } from "./request-body.ts";

export const responses = "/v1/responses";
export const messages = "/v1/messages";

export interface BudgetRequest {
  readonly method: string;
  readonly target: string;
  /** One complete text message after reassembly, or one HTTP body. */
  readonly transport: "text" | "binary" | "http";
  readonly body: Buffer;
}

export interface QuotaRequest {
  readonly kind: "prepare" | "generate" | "messages";
  readonly model: string;
  readonly target: string;
  readonly billing: "quota";
  /** Send this checked body with its own byte length, never the original buffer. */
  readonly body: string;
}

export type Request = QuotaRequest | { readonly kind: "discover" };

const strict = { onExcessProperty: "error" } as const;
const named = {
  name: Schema.NonEmptyString,
  description: Schema.String,
  defer_loading: Schema.optionalKey(Schema.Boolean),
};
const localFunction = Schema.Struct({
  ...named,
  type: Schema.Literal("function"),
  parameters: Schema.JsonObject,
  strict: Schema.Boolean,
});
const custom = Schema.Struct({
  ...named,
  type: Schema.Literal("custom"),
  format: Schema.Struct({
    type: Schema.Literal("grammar"),
    syntax: Schema.String,
    definition: Schema.String,
  }),
});
// Namespace members are declarations. Only a top-level search may ask
// the client to load more, and it never runs on the provider.
const namespace = Schema.Struct({
  type: Schema.Literal("namespace"),
  name: Schema.NonEmptyString,
  description: Schema.String,
  tools: Schema.NonEmptyArray(Schema.Union([localFunction, custom])),
});
const additionalTools = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("additional_tools"),
    id: Schema.NonEmptyString,
    role: Schema.Literal("developer"),
    tools: Schema.NonEmptyArray(namespace),
  }),
  strict
);
const search = Schema.Struct({
  type: Schema.Literal("tool_search"),
  execution: Schema.Literal("client"),
  description: Schema.String,
  parameters: Schema.JsonObject,
});
const declarations = Schema.Array(
  Schema.Union([localFunction, custom, namespace])
);
const load = Schema.decodeUnknownOption(declarations, strict);
const object = Schema.is(Schema.JsonObject);
const safeInput = (item: Schema.Json, allowAdditional: boolean) => {
  if (!object(item)) {
    return true;
  }
  if (item.type === "additional_tools") {
    return allowAdditional && Option.isSome(additionalTools(item));
  }
  if (item.type === "tool_search_output") {
    return item.execution === "client" && Option.isSome(load(item.tools));
  }
  if (item.type === "tool_search_call") {
    return item.execution === "client" && item.tools === undefined;
  }
  return item.tools === undefined;
};
const common = {
  model: Schema.NonEmptyString,
  stream: Schema.optionalKey(Schema.Boolean),
  temperature: Schema.optionalKey(Schema.Finite),
  top_p: Schema.optionalKey(Schema.Finite),
};
const createBody = Schema.decodeUnknownOption(
  Schema.Struct({
    ...common,
    type: Schema.Literal("response.create"),
    generate: Schema.optionalKey(Schema.Boolean),
    store: Schema.optionalKey(Schema.Literal(false)),
    client_metadata: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String)
    ),
    input: Schema.optionalKey(
      Schema.Union([Schema.String, Schema.Array(Schema.Json)])
    ),
    tools: Schema.optionalKey(
      Schema.Array(Schema.Union([localFunction, custom, namespace, search]))
    ),
    tool_choice: Schema.optionalKey(
      Schema.Literals(["auto", "none", "required"])
    ),
    previous_response_id: Schema.optionalKey(Schema.String),
    event_id: Schema.optionalKey(Schema.String),
    instructions: Schema.optionalKey(Schema.String),
    reasoning: Schema.optionalKey(Schema.NullOr(Schema.JsonObject)),
    text: Schema.optionalKey(Schema.JsonObject),
    include: Schema.optionalKey(Schema.Array(Schema.String)),
    parallel_tool_calls: Schema.optionalKey(Schema.Boolean),
    max_output_tokens: Schema.optionalKey(Schema.Int),
    prompt_cache_key: Schema.optionalKey(Schema.String),
    truncation: Schema.optionalKey(Schema.String),
  }).check(
    Schema.makeFilter(
      ({ input, tools }) =>
        input === undefined ||
        Schema.is(Schema.String)(input) ||
        input.every((item, index) =>
          safeInput(item, index === 0 && tools === undefined)
        )
    )
  ),
  strict
);

const messageBody = Schema.decodeUnknownOption(
  Schema.Struct({
    ...common,
    messages: Schema.Array(Schema.JsonObject),
    max_tokens: Schema.Int,
    tools: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          ...named,
          input_schema: Schema.JsonObject,
        })
      )
    ),
    context_management: Schema.optionalKey(
      Schema.Struct({
        edits: Schema.Tuple([
          Schema.Struct({
            type: Schema.Literal("clear_thinking_20251015"),
            keep: Schema.Literal("all"),
          }),
        ]),
      })
    ),
    system: Schema.optionalKey(
      Schema.Union([Schema.String, Schema.Array(Schema.JsonObject)])
    ),
    thinking: Schema.optionalKey(Schema.JsonObject),
    output_config: Schema.optionalKey(Schema.JsonObject),
    top_k: Schema.optionalKey(Schema.Int),
    stop_sequences: Schema.optionalKey(Schema.Array(Schema.String)),
    metadata: Schema.optionalKey(Schema.JsonObject),
    cache_control: Schema.optionalKey(Schema.JsonObject),
  }),
  strict
);

export const classify = Option.liftThrowable(
  ({ method, target, transport, body }: BudgetRequest): Request | undefined => {
    if (
      transport === "http" &&
      method === "GET" &&
      target === "/v1/models" &&
      body.length === 0
    ) {
      return { kind: "discover" };
    }
    const create =
      transport === "text" && method === "GET" && target === responses;
    const message =
      transport === "http" &&
      method === "POST" &&
      (target === messages || target === "/v1/messages?beta=true");
    if (!(create || message) || body.length > bodyLimit) {
      return;
    }
    const fields = requestFields(body);
    if (fields === undefined || fields === "duplicate") {
      return;
    }
    const invalid = create
      ? Option.isNone(createBody(fields))
      : Option.isNone(messageBody(fields));
    if (invalid || !Schema.is(Schema.NonEmptyString)(fields.model)) {
      return;
    }
    const kind = fields.generate === false ? "prepare" : "generate";
    return {
      kind: create ? kind : "messages",
      model: fields.model,
      target,
      billing: "quota",
      // Send the same tool definitions we checked, even with nested duplicate keys.
      body: JSON.stringify(fields),
    };
  }
);
