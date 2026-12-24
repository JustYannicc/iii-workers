// A request's body as the rules read it: every field it holds, at any depth.
import { Schema } from "effect";

export type Json = typeof Schema.Json.Type;

/** Whether a JSON value holds fields: an object, not a list. */
export const isFields: (
  value: Json | undefined
) => value is Readonly<Record<string, Json>> = Schema.is(
  Schema.Record(Schema.String, Schema.Json)
);
