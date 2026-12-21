// One non-renewing budget across connections. Unlike a daily usage cap,
// dispatch consumes a slot permanently, even if no usage ever arrives.
import { Effect, Option, Schema } from "effect";

import { requestFields } from "./cap-json.ts";
import type { RequestFields } from "./cap-json.ts";
import { bodyLimit } from "./request-body.ts";

const responses = "/v1/responses";
const messages = "/v1/messages";
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const id = Schema.String.check(Schema.isUUID(4), Schema.isLowercased());
const validId = Schema.is(id);
const route = Schema.Struct({
  endpoint: Schema.Literals([responses, messages]),
  model: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  billing: Schema.Literal("quota"),
});
const debit = Schema.Struct({
  id,
  kind: Schema.Literals(["prepare", "generate", "messages", "discover"]),
  retry: Schema.Boolean,
});

// Pre-provision once. Never initialize on read, expire individual debits,
// or replace a lost row with an empty budget.
export const RequestBudget = Schema.Struct({
  requests: count,
  discovery: count,
  routes: Schema.Array(route),
  debits: Schema.Array(debit),
});
const readBudget = Schema.decodeUnknownOption(
  Schema.fromJsonString(RequestBudget),
  {
    onExcessProperty: "error",
  }
);

/** Bound by the gateway to one durable row for the entire allowance.
 * Compare the exact read value. Only a confirmed commit returns true.
 * False means contention, a lost acknowledgement must fail the effect. */
export interface BudgetStore {
  readonly read: Effect.Effect<string | undefined, unknown>;
  readonly swap: (
    expected: string,
    next: string
  ) => Effect.Effect<boolean, unknown>;
}

export interface Attempt {
  /** Fresh gateway UUID per upstream attempt, stable only for a retry of the debit. */
  readonly id: string;
  readonly retry: boolean;
  readonly signal: AbortSignal;
}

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
  readonly body: string;
}

type Request = QuotaRequest | { readonly kind: "discover" };

const common = new Set([
  "model",
  "stream",
  "temperature",
  "top_p",
  "tools",
  "tool_choice",
]);
const responseFields = new Set([
  ...common,
  "type",
  "generate",
  "input",
  "previous_response_id",
  "event_id",
  "instructions",
  "reasoning",
  "text",
  "include",
  "parallel_tool_calls",
  "max_output_tokens",
  "prompt_cache_key",
  "store",
  "truncation",
]);
const messageFields = new Set([
  ...common,
  "messages",
  "max_tokens",
  "system",
  "thinking",
  "output_config",
  "top_k",
  "stop_sequences",
  "metadata",
  "cache_control",
]);
const tools = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      type: Schema.optionalKey(Schema.Literals(["function", "custom"])),
      name: Schema.NonEmptyString,
    })
  )
);
const validCreate = Schema.is(
  Schema.Struct({
    type: Schema.Literal("response.create"),
    generate: Schema.optionalKey(Schema.Boolean),
    store: Schema.optionalKey(Schema.Literal(false)),
    tools,
  })
);
const validMessage = Schema.is(Schema.Struct({ tools }));
const validRetry = Schema.is(Schema.Boolean);
const classifyBody = (fields: RequestFields, create: boolean) => {
  const allowed = create ? responseFields : messageFields;
  if (Object.keys(fields).some((key) => !allowed.has(key))) {
    return;
  }
  if (!create) {
    return validMessage(fields) ? "messages" : undefined;
  }
  if (!validCreate(fields)) {
    return;
  }
  return fields.generate === false ? "prepare" : "generate";
};

const classify = Option.liftThrowable(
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
    if (
      fields === undefined ||
      fields === "duplicate" ||
      !Schema.is(Schema.NonEmptyString)(fields.model)
    ) {
      return;
    }
    const kind = classifyBody(fields, create);
    if (kind === undefined) {
      return;
    }
    return {
      kind,
      model: fields.model,
      target,
      billing: "quota",
      // Send the same tool definitions we checked, even with nested duplicate keys.
      body: JSON.stringify(fields),
    };
  }
);

const unavailable = { kind: "unavailable" } as const;
const denied = { kind: "denied" } as const;
const stopped = { kind: "cancelled" } as const;

const reserve = Effect.fnUntraced(function* reserve(
  store: BudgetStore,
  { id: reservation, retry, signal }: Attempt,
  request: Request
) {
  if (!validId(reservation) || !validRetry(retry)) {
    return unavailable;
  }
  for (let conflict = 0; conflict < 32; conflict += 1) {
    if (signal.aborted) {
      return stopped;
    }
    const expected = yield* store.read;
    const row = Option.getOrUndefined(readBudget(expected));
    if (expected === undefined || row === undefined) {
      return unavailable;
    }
    const seen = new Set(row.debits.map((entry) => entry.id));
    const reads = row.debits.filter(
      (entry) => entry.kind === "discover"
    ).length;
    const used = row.debits.length - reads;
    if (
      seen.size !== row.debits.length ||
      reads > row.discovery ||
      used > row.requests
    ) {
      return unavailable;
    }
    if (seen.has(reservation)) {
      return { kind: "replay" } as const;
    }
    if (request.kind !== "discover") {
      const path = request.kind === "messages" ? messages : responses;
      if (
        !row.routes.some(
          (entry) => entry.endpoint === path && entry.model === request.model
        )
      ) {
        return denied;
      }
    }
    if (
      request.kind === "discover"
        ? reads >= row.discovery
        : used >= row.requests
    ) {
      return { kind: "exhausted" } as const;
    }
    const next = JSON.stringify({
      ...row,
      debits: [...row.debits, { id: reservation, kind: request.kind, retry }],
    });
    if (signal.aborted) {
      return stopped;
    }
    const committed: unknown = yield* store.swap(expected, next);
    if (committed === true) {
      return { kind: "reserved", routes: row.routes } as const;
    }
    if (committed !== false) {
      return unavailable;
    }
  }
  return unavailable;
});

/** The callback sends exactly once on a pre-scoped quota route. Pass
 * cancellation and disconnect through the same signal. No implicit retries. */
export const withRequestBudget = <A, E, R>(
  store: BudgetStore,
  attempt: Attempt,
  input: BudgetRequest,
  forward: (
    request: QuotaRequest,
    signal: AbortSignal
  ) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* dispatch() {
    const request = Option.getOrUndefined(classify(input));
    if (!request) {
      return denied;
    }
    const result = yield* reserve(store, attempt, request).pipe(
      Effect.timeout("5 seconds"),
      Effect.catchCause(() => Effect.succeed(unavailable))
    );
    if (result.kind !== "reserved") {
      return result;
    }
    if (attempt.signal.aborted) {
      return stopped;
    }
    if (request.kind === "discover") {
      const models = new Set(result.routes.map((entry) => entry.model));
      return { kind: "models", models: [...models] } as const;
    }
    const value = yield* forward(request, attempt.signal);
    return { kind: "forwarded", value } as const;
  });
