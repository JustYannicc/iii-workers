import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Call = Schema.Struct({
  id: Schema.String,
  function_id: Schema.String,
  namespace: Schema.String,
  arguments: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ session_id: Schema.optionalKey(Schema.String) })
    )
  ),
  description: Schema.optionalKey(Schema.String),
});
const Turn = {
  step: Schema.Int,
  session_id: Schema.String,
  turn_id: Schema.String,
};
const Envelope = { ...Turn, call: Call };
const nestedPage = Schema.optionalKey(
  Schema.NullOr(Schema.Struct({ url: Schema.optionalKey(Schema.String) }))
);
const input = Schema.Struct({
  ...Envelope,
  result: Schema.Struct({
    is_error: Schema.Boolean,
    content: Schema.optionalKey(Schema.Array(Schema.Json)),
    details: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          session_id: Schema.optionalKey(Schema.String),
          url: Schema.optionalKey(Schema.String),
          page: nestedPage,
          details: nestedPage,
          ok: Schema.optionalKey(Schema.Boolean),
          error: Schema.optionalKey(Schema.Json),
          download: Schema.optionalKey(Schema.Json),
        })
      )
    ),
  }),
});
const output = Schema.Struct({
  decision: Schema.Literal("continue"),
  mutations: Schema.optionalKey(
    Schema.Struct({ content: Schema.Array(Schema.Json) })
  ),
});

export const reason = defineFunction({
  callerBound: true,
  id: "browser-hints::reason",
  description:
    "Recognizes a fixed reason for continuing on a website before a browser call. For the harness only.",
  internal: true,
  readOnly: true,
  input: Schema.Struct(Envelope),
  output,
});
export const visit = defineFunction({
  callerBound: true,
  id: "browser-hints::visit",
  description:
    "Adds a worker suggestion after a successful navigation and records continued website use. For the harness only.",
  internal: true,
  readOnly: true,
  input,
  output,
});

export const tools = defineFunction({
  callerBound: true,
  id: "browser-hints::tools",
  description:
    "Remember only eligible function IDs in the current harness step. For the harness only.",
  internal: true,
  readOnly: true,
  input: Schema.Struct({
    ...Turn,
    own_namespace: Schema.String,
    generate: Schema.Struct({
      tools: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  }),
  output,
});
