/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where a page of a list ended: at a time, which goes for every account, host and project alike, so
// there is one place to go on from and not one for each. A row that changes meanwhile moves to the front,
// where the next reading of page 1 finds it, and moves no other out of the way, as a page number does.
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

import { invalid } from "./problems.ts";

/** What of a list's question decides its order and its pages; the rest is the worker's own. */
export interface Listing {
  readonly cursor?: string | undefined;
  readonly fresh?: boolean | undefined;
  /** 50 unless given. */
  readonly limit?: number | undefined;
  /** By the last change unless given. */
  readonly sort?: "created" | "oldest" | "updated" | undefined;
}

const Place = Schema.Struct({
  /** The time of the last row, as the service gives it. */
  at: Schema.String,
  question: Schema.String,
  /** The rows of that second that were given already. */
  seen: Schema.Array(Schema.String),
});
export type Place = typeof Place.Type;
const placeIn = Schema.decodeUnknownOption(Schema.fromJsonString(Place));

/** The question a cursor belongs to, without what may differ between two pages of it. */
const digest = ({ cursor: _, fresh: __, limit: ___, ...question }: Listing) =>
  createHash("sha256")
    .update(JSON.stringify(question))
    .digest("hex")
    .slice(0, 16);

export const cursorOf = (input: Listing, at: string, seen: readonly string[]) =>
  Buffer.from(JSON.stringify({ at, question: digest(input), seen })).toString(
    "base64url"
  );

/** The place a cursor names; the failure for one that is none, or of another question. */
export const placeOf = (input: Listing) => {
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
