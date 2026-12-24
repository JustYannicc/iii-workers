// What llm-router calls on this worker, under the ids it calls every model provider by.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { PROVIDER } from "./harness.ts";

/** The write end of the stream a model answers on: the SDK hands the handler a live one. */
const Writer = Schema.Unknown.annotate({
  description: "The stream the answer is written to, as an iii stream ref.",
});

export const stream = defineFunction({
  description:
    "Answers the next step of a running automation as a model's message. llm-router calls it.",
  id: `provider::${PROVIDER}::stream`,
  input: Schema.Struct({
    model: Schema.String,
    session_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    writer_ref: Writer,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const onRouterReady = defineFunction({
  description:
    "Declares this worker to llm-router again, each time the router starts.",
  id: `provider::${PROVIDER}::on_router_ready`,
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});
