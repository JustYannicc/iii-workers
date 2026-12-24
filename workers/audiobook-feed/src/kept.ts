// What the feeds had of a book, kept while it is out of them: on its own record when it was taken
// out, beside the record's own account (`kept`) while another copy is tried, so a copy that fails or
// never ends loses nothing. It goes only when another copy or an import takes its place.
import { Schema } from "effect";

import { Kept } from "./contracts.ts";
import type { Entry } from "./contracts.ts";

/** The book the feeds have, or had last, with whose copy it is. */
export const hadOf = (record: Entry | undefined): Kept | undefined => {
  if (record?.book === undefined) {
    return record?.kept;
  }
  // The rest is the record's own: how its copy goes, not whose the book is.
  const {
    asin: _asin,
    book,
    feed: _feed,
    kept: _kept,
    reason: _reason,
    status: _status,
    title: _title,
    tried_at: _tried,
    ...whose
  } = record;
  return { ...whose, book };
};

/** The same, as a record that tries another copy carries it. */
export const keeping = (record: Entry | undefined) => {
  const kept = hadOf(record);
  return kept === undefined ? {} : { kept };
};

const isSame = Schema.toEquivalence(Kept);

/** Whether two records have the same book of the feeds, or both none. */
export const haveSame = (one: Entry | undefined, other: Entry | undefined) => {
  const [had, has] = [hadOf(one), hadOf(other)];
  return had === undefined || has === undefined
    ? had === has
    : isSame(had, has);
};
