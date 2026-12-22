import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** The engine's own listing, with only the fields read here. */
export const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.NullOr(Schema.String)),
        name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    ),
  }),
});
