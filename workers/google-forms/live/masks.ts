// How Google applies an update mask to an item: every field the mask names becomes what was sent,
// or goes when nothing was sent for it, and the rest stays.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#updateitemrequest
import { Schema } from "effect";

type Json = typeof Schema.Json.Type;

const JsonObject = Schema.Record(Schema.String, Schema.Json);
const isObject = Schema.is(JsonObject);

/** A question asks one thing: setting another takes the one before away. */
const isAsked = (field: string) => field.endsWith("Question");

const withField = (
  into: Json,
  sent: Json,
  [field = "", ...rest]: readonly string[]
): Json => {
  const now = isObject(into) ? into : {};
  const given = isObject(sent) ? (sent[field] ?? null) : null;
  const next =
    rest.length === 0 ? given : withField(now[field] ?? null, given, rest);
  return Object.fromEntries([
    ...Object.entries(now).filter(
      ([name]) => name !== field && !(isAsked(field) && isAsked(name))
    ),
    ...(next === null ? [] : [[field, next] as const]),
  ]);
};

const jsonOf = Schema.decodeUnknownSync(JsonObject);

/** The item once Google applied what was sent for the fields of the mask. */
export const updated = (
  item: Parameters<typeof jsonOf>[0],
  sent: Parameters<typeof jsonOf>[0],
  mask: string
) => {
  let next: Json = jsonOf(item);
  for (const field of mask.split(",")) {
    next = withField(next, jsonOf(sent), field.split("."));
  }
  return jsonOf(next);
};
