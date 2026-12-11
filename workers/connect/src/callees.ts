import { Schema } from "effect";
// Functions of other workers that connect calls. Their contracts live here, where they are
// called, not in contracts.ts, which holds connect's own.
import { defineFunction } from "iii-effect/contract";

/** The engine: the workers connected to it, by the name each runs under. */
export const workersList = defineFunction({
  description: "Lists the workers connected to the engine.",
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
