// Stock web ignores unknown request fields. Check support before sending any URL.
import { Effect, Option, Schema } from "effect";
import { call, defineFunction, EvlogLogger } from "iii-effect";

import { configurationGet } from "./callees.ts";

const info = defineFunction({
  id: "engine::functions::info",
  description: "Reads the registered request schema for web::fetch.",
  input: Schema.Struct({ function_id: Schema.Literal("web::fetch") }),
  output: Schema.Struct({
    function_id: Schema.String,
    request_schema: Schema.Unknown,
  }),
});

const supportsPublicOnly = Schema.is(
  Schema.Struct({
    properties: Schema.Struct({
      public_only: Schema.Struct({ type: Schema.Literal("boolean") }),
    }),
  })
);

export const declaresPublicOnly = Effect.gen(function* checkSchema() {
  const log = yield* EvlogLogger;
  const answer = yield* call(info, { function_id: "web::fetch" }).pipe(
    Effect.catch(() =>
      Effect.logWarning("Could not read web's request schema").pipe(
        Effect.as(null)
      )
    )
  );
  if (
    answer?.function_id === "web::fetch" &&
    supportsPublicOnly(answer.request_schema)
  ) {
    return true;
  }
  log.set({
    site_icon: {
      skipped:
        answer === null ? "web_schema_unreadable" : "public_only_unsupported",
    },
  });
  return false;
});

// Find the entry web itself observes, including custom III_CONFIG_NAME values.
const observers = defineFunction({
  id: "engine::observers::list",
  description: "Lists observers of configuration changes.",
  input: Schema.Struct({
    function_id: Schema.Literal("configuration::on-updated"),
  }),
  output: Schema.Struct({
    observers: Schema.Array(
      Schema.Struct({
        filters: Schema.Unknown,
        state: Schema.String,
        target: Schema.Struct({ function_id: Schema.String }),
        worker: Schema.Struct({
          worker_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      })
    ),
  }),
});

const filter = Schema.decodeUnknownOption(
  Schema.Struct({
    $and: Schema.Array(
      Schema.Struct({
        "input.id": Schema.optionalKey(
          Schema.Struct({ $eq: Schema.NonEmptyString })
        ),
      })
    ),
  })
);

const entry = Effect.gen(function* observedEntry() {
  const listed = yield* call(observers, {
    function_id: "configuration::on-updated",
  });
  const active = listed.observers.filter(
    (item) =>
      item.state === "active" &&
      item.worker.worker_name === "web" &&
      item.target.function_id === "web::on-config-change"
  );
  if (active.length !== 1) {
    return;
  }
  const conditions = filter(active[0]?.filters);
  if (Option.isNone(conditions)) {
    return;
  }
  const ids = conditions.value.$and.flatMap((part) =>
    part["input.id"] ? [part["input.id"].$eq] : []
  );
  return ids.length === 1 ? ids[0] : undefined;
});

// The configuration worker validates and expands this value for web. An absent switch
// means the permissive default. Refuse unknown policy switches as well.
const restricted = Schema.decodeUnknownOption(
  Schema.Struct({
    allow_loopback: Schema.Literal(false),
    default_timeout_ms: Schema.optionalKey(Schema.Int),
    max_timeout_ms: Schema.optionalKey(Schema.Int),
    default_response_bytes: Schema.optionalKey(Schema.Int),
    max_response_bytes: Schema.optionalKey(Schema.Int),
    max_transform_bytes: Schema.optionalKey(Schema.Int),
    max_redirects: Schema.optionalKey(Schema.Int),
    page_reader: Schema.optionalKey(Schema.NullOr(Schema.String)),
    page_reader_allow_query: Schema.optionalKey(Schema.Boolean),
    user_agent: Schema.optionalKey(Schema.String),
    inject_guidance: Schema.optionalKey(Schema.Boolean),
  }),
  { onExcessProperty: "error" }
);

const refusal = Effect.gen(function* checkWeb() {
  const id = yield* entry;
  if (id === undefined) {
    return "web_entry_unknown";
  }
  const result = yield* call(
    configurationGet,
    { id, raw: false },
    { namespace: "default" }
  );
  if (result.id !== id) {
    return "web_entry_mismatch";
  }
  if (
    Schema.is(Schema.Struct({ allow_loopback: Schema.Literal(true) }))(
      result.value
    )
  ) {
    return "web_allows_loopback";
  }
  return Option.isSome(restricted(result.value)) ? null : "web_policy_unknown";
}).pipe(
  Effect.catch(() =>
    Effect.logWarning("Could not verify web's address policy").pipe(
      Effect.as("web_config_unreadable")
    )
  )
);

export const webIsRestricted = Effect.gen(function* checkPolicy() {
  const reason = yield* refusal;
  if (reason === null) {
    return true;
  }
  (yield* EvlogLogger).set({ site_icon: { skipped: reason } });
  return false;
});
