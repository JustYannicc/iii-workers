// What llm-router calls on this worker, under the ids it calls every model provider by.
import { constUndefined } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { PROVIDER } from "./harness.ts";

/** One message of a model's stream, as `frameOf` makes it. */
export type Frame =
  | { readonly type: "done"; readonly message: Schema.Json }
  | { readonly type: "error"; readonly error: Schema.Json };

/** What a model's answer is written to. */
export interface Writer {
  readonly send: (message: Frame) => Promise<void>;
  readonly close: () => Promise<void>;
}

/**
 * The write end of an iii stream, as iii-sdk hands a handler a live one. Declared by what it can do,
 * so this file needs no SDK and a page can import it, and passed on as it is, never as JSON.
 */
const WriterSchema = Schema.declare(
  (input: unknown): input is Writer =>
    Predicate.hasProperty(input, "send") &&
    Predicate.isFunction(input.send) &&
    Predicate.hasProperty(input, "close") &&
    Predicate.isFunction(input.close),
  {
    description: "The write end of an iii stream: a stream ref on the wire.",
    identifier: "Writer",
    toCodecJson: constUndefined,
  }
);

export const stream = defineFunction({
  description:
    "Answers the next step of a running automation as a model's message. llm-router calls it.",
  id: `provider::${PROVIDER}::stream`,
  takesMore: "iii's llm-router calls it, and a new one may send more.",
  input: Schema.Struct({
    model: Schema.String,
    session_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    writer_ref: WriterSchema,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const onRouterReady = defineFunction({
  description:
    "Declares this worker to llm-router again, each time the router starts.",
  id: `provider::${PROVIDER}::on_router_ready`,
  takesMore: "The engine adds its own fields to what an observer gets.",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});
