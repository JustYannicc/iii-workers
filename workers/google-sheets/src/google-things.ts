// Things of a spreadsheet in Google's own form, handed back as they came.
import { Schema } from "effect";

export const Thing = Schema.Record(Schema.String, Schema.Json);
export type GoogleThing = typeof Thing.Type;
export const isThing = Schema.is(Thing);

const isId = Schema.is(Schema.Union([Schema.String, Schema.Int]));
/** An id as text: Google takes a number written as one too, and leaves out a 0. */
export const idOf = (value: typeof Schema.Json.Type | undefined) =>
  isId(value) ? `${value}` : "0";
