/* oxlint-disable max-classes-per-file, no-redeclare -- the worker's failures, one place; a schema and its type share a name. */
// What any function of this worker can fail with. The public services it reads are named by
// `source`, so a caller knows whom to blame and whether asking again later can help.
import { Schema } from "effect";

const lastReadField = {
  last_read: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "When this was last read successfully (UTC), where the function keeps that; null when it isn't known.",
    })
  ),
};

/** The end of a failure's message where it is known when the service was last read. */
const lastReadWords = (last: string | null | undefined) =>
  last === undefined
    ? ""
    : ` ${last === null ? "When it was last read isn't known." : `It was last read at ${last}.`}`;

/** The public service did not answer, answered 5xx, or asked to slow down. Asking later may work. */
export class SourceUnavailable extends Schema.TaggedError<SourceUnavailable>()(
  "SourceUnavailable",
  { reason: Schema.String, source: Schema.String, ...lastReadField }
) {
  override get message() {
    return `${this.source} is not answering right now (${this.reason}). Try again later.${lastReadWords(this.last_read)}`;
  }

  /** The same failure, saying when the service was last read. */
  lastReadAt(last: string | null) {
    return new SourceUnavailable({
      last_read: last,
      reason: this.reason,
      source: this.source,
    });
  }
}

/** The public service refused the request (4xx): asking again the same way will not help. */
export class SourceRefused extends Schema.TaggedError<SourceRefused>()(
  "SourceRefused",
  {
    reason: Schema.String,
    source: Schema.String,
    status: Schema.Int,
    ...lastReadField,
  }
) {
  override get message() {
    return `${this.source} refused the request (${this.status}): ${this.reason}${lastReadWords(this.last_read)}`;
  }

  /** The same failure, saying when the service was last read. */
  lastReadAt(last: string | null) {
    return new SourceRefused({
      last_read: last,
      reason: this.reason,
      source: this.source,
      status: this.status,
    });
  }
}

/** The public service answered with something this worker does not understand. */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  { reason: Schema.String, source: Schema.String, ...lastReadField }
) {
  override get message() {
    return `${this.source} answered in a shape this worker does not know: ${this.reason}${lastReadWords(this.last_read)}`;
  }

  /** The same failure, saying when the service was last read. */
  lastReadAt(last: string | null) {
    return new UnexpectedAnswer({
      last_read: last,
      reason: this.reason,
      source: this.source,
    });
  }
}

/** Nothing is known under what was given: a station, a dataset, a postcode. */
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  given: Schema.String,
  what: Schema.String,
}) {
  override get message() {
    return `No ${this.what} found for ${JSON.stringify(this.given)}.`;
  }
}

/** A file is larger than this worker downloads (setting `most_download_megabytes`). */
export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  bytes: Schema.Int.annotate({
    description: "How much arrived before the limit stopped it.",
  }),
  limit: Schema.String.annotate({
    description:
      "Which limit stopped it: this worker's most_download_megabytes, or the web worker's max_response_bytes.",
  }),
  url: Schema.String,
}) {
  override get message() {
    return `${this.url} is larger than ${this.limit} lets through (${this.bytes} bytes arrived). Use the url directly, or raise ${this.limit}.`;
  }
}

/** A file is in a format swiss-open-data::datasets::fetch does not read into rows. */
export class UnreadableFormat extends Schema.TaggedError<UnreadableFormat>()(
  "UnreadableFormat",
  { format: Schema.String, url: Schema.String }
) {
  override get message() {
    return `${this.url} is ${this.format}, which this worker does not read into rows (it reads CSV, JSON and GeoJSON). Use the url directly.`;
  }
}

/**
 * Nobody publishes this as open data for that place: the function stands, and says so, rather than
 * guess. `where` says what is covered.
 */
export class NotPublished extends Schema.TaggedError<NotPublished>()(
  "NotPublished",
  { what: Schema.String, where: Schema.String }
) {
  override get message() {
    return `${this.what} is not published as open data there. Covered: ${this.where}.`;
  }
}

/** What reading a public service can fail with, whatever the function. */
export const SourceFailure = Schema.Union([
  SourceUnavailable,
  SourceRefused,
  UnexpectedAnswer,
]);
export type SourceFailure = typeof SourceFailure.Type;
