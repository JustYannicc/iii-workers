// llm-router's front door for embeddings, as a contract. Only the fields this worker uses.
// https://github.com/iii-hq/workers/tree/main/llm-router
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export const routerEmbed = defineFunction({
  description:
    "Text embeddings through the first embed-capable provider (iii's llm-router).",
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
