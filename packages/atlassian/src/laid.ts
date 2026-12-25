// Laying a call over what is there, for a mark's `filled`: Atlassian takes everything a thing has
// and empties what a call leaves out, so that goes back as it is.
import { Predicate } from "effect";
import type { Schema } from "effect";

import { valueAt } from "./given.ts";
import type { Given } from "./given.ts";

type Value = Schema.Json | undefined;

const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);
const entriesOf = (value: Value) =>
  isRecord(value) ? Object.entries(value) : [];

/** The fields of `now` that hold something, with those of `given` in their place. */
export const laidOver = (now: Value, given: Value): Schema.JsonObject =>
  Object.fromEntries([
    ...entriesOf(now).filter(([, value]) => value !== null),
    ...entriesOf(given),
  ]);

/** The call with `now` in its body, where the body does not say otherwise. */
export const bodyOver = (given: Given, now: Value): Given =>
  laidOver(given, { body: laidOver(now, valueAt(given, "body")) });
