/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where a page of a list ended: at a time, which goes for every account, GitLab and project alike, so
// there is one place to go on from and not one for each. A row that changes meanwhile moves to the front,
// where the next reading of page 1 finds it, and moves no other out of the way, as a page number does.
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

import type { ListInput } from "../contracts/items.ts";
import { invalid } from "./problems.ts";

const Place = Schema.Struct({
  /** The time of the last row, as GitLab gives it: to the second. */
  at: Schema.String,
  question: Schema.String,
  /** The rows of that second that were given already. */
  seen: Schema.Array(Schema.String),
});
export type Place = typeof Place.Type;
const placeIn = Schema.decodeUnknownOption(Schema.fromJsonString(Place));

/** The question a cursor belongs to, without what may differ between two pages of it. */
const digest = ({ cursor: _, fresh: __, limit: ___, ...question }: ListInput) =>
  createHash("sha256")
    .update(JSON.stringify(question))
    .digest("hex")
    .slice(0, 16);

export const cursorOf = (
  input: ListInput,
  at: string,
  seen: readonly string[]
) =>
  Buffer.from(JSON.stringify({ at, question: digest(input), seen })).toString(
    "base64url"
  );

/** The place a cursor names; the failure for one that is none, or of another question. */
export const placeOf = (input: ListInput) => {
  if (input.cursor === undefined) {
    return;
  }
  const place = Option.getOrUndefined(
    placeIn(Buffer.from(input.cursor, "base64url").toString("utf-8"))
  );
  return place === undefined ||
    place.question !== digest(input) ||
    Number.isNaN(Date.parse(place.at))
    ? invalid("This cursor belongs to another list: start again without it.")
    : place;
};
