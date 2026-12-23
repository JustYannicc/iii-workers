// The title and model of T3's a chat was last given. The chat keeps them itself, in its metadata, so
// that a change of the person's own can be told from one of T3's.
import { Option, Schema } from "effect";

import type { ModelChoice } from "../t3/wire.ts";

/** A model as the console names it. */
export const modelKey = ({
  instanceId,
  model,
}: Pick<ModelChoice, "instanceId" | "model">) => `${instanceId}::${model}`;

export const TITLE = "t3_title";
export const MODEL = "t3_model";
/** When the chat was given the model, in epoch milliseconds. */
export const MODEL_AT = "t3_model_at";

const Marks = Schema.Struct({
  [MODEL]: Schema.optional(Schema.String),
  [MODEL_AT]: Schema.optional(Schema.Finite),
  [TITLE]: Schema.optional(Schema.String),
});
const readTold = Schema.decodeUnknownOption(Marks);

export const toldIn = (metadata: Parameters<typeof readTold>[0]) => {
  const told = Option.getOrUndefined(readTold(metadata));
  return {
    model: told?.[MODEL],
    modelAt: told?.[MODEL_AT] ?? 0,
    title: told?.[TITLE],
  };
};
export type Told = ReturnType<typeof toldIn>;
