/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// What a read produces, before it is cut to the part one answer returns.
import { Schema } from "effect";

import { Kind, Step } from "./contracts.ts";

export const Reading = Schema.Struct({
  author: Schema.NullOr(Schema.String),
  /** False when part of it is known to be missing: answered, and not kept. */
  complete: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  durationSeconds: Schema.NullOr(Schema.Finite),
  kind: Kind,
  language: Schema.NullOr(Schema.String),
  notes: Schema.Array(Schema.String),
  paywalled: Schema.Boolean,
  published: Schema.NullOr(Schema.String),
  site: Schema.NullOr(Schema.String),
  text: Schema.String,
  /** The same text with a time at the start of every paragraph; video and audio only. */
  timedText: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  url: Schema.String,
  /** The addresses the link led through before `url`, in order; absent when it led nowhere. */
  redirects: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What limits trust in the text. */
  warnings: Schema.Array(Schema.String),
});
export type Reading = typeof Reading.Type;

/** A finished read as it is kept. */
export const Kept = Schema.Struct({
  link: Schema.String,
  readAt: Schema.String,
  /** Absent on copies kept before reads had their own ids. */
  readId: Schema.optionalKey(Schema.String),
  reading: Reading,
  steps: Schema.Array(Step),
});
export type Kept = typeof Kept.Type;

/** A reading with nothing but its text and where it came from; callers spread over it. */
export const plainReading = (
  kind: Kind,
  url: string,
  text: string
): Reading => ({
  author: null,
  complete: true,
  description: null,
  durationSeconds: null,
  kind,
  language: null,
  notes: [],
  paywalled: false,
  published: null,
  site: null,
  text,
  timedText: null,
  title: null,
  url,
  warnings: [],
});

/** A field that is absent, empty or only spaces is null. */
export const orNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

/** The part of `text` one answer returns: cut at a line end where one is near. */
export const slice = (
  text: string,
  offset: number,
  maxChars: number
): { readonly text: string; readonly nextOffset: number | null } => {
  const start = Math.min(offset, text.length);
  const hardEnd = start + maxChars;
  if (hardEnd >= text.length) {
    return { nextOffset: null, text: text.slice(start) };
  }
  // A cut in the last fifth of the window keeps a paragraph whole without wasting the answer.
  const lineEnd = text.lastIndexOf("\n", hardEnd - 1);
  const end = lineEnd > start + maxChars * 0.8 ? lineEnd + 1 : hardEnd;
  return { nextOffset: end, text: text.slice(start, end) };
};
