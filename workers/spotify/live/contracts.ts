// The engine's own functions the proof calls, with only the fields it reads.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

export const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        status: Schema.String,
      })
    ),
  }),
});

export const secretsSet = defineFunction({
  description: "Store a secret for named consumers.",
  id: "secrets::set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Unknown,
});

export const secretsDelete = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Unknown,
});

export const secretsList = defineFunction({
  description: "The names of the secrets in the store, never their values.",
  id: "secrets::list",
  input: Schema.Struct({}),
  output: Schema.Unknown,
});
