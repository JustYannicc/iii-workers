/* oxlint-disable max-classes-per-file -- the failures are one-line tagged classes callers import from one place. */
// Failures. None carries a message's text, a title or a query: they reach the caller and the
// wide event.
import { Schema } from "effect";

import { Action, SourceName } from "./shapes.ts";

export class InvalidDate extends Schema.TaggedError<InvalidDate>()(
  "InvalidDate",
  { field: Schema.String, given: Schema.String }
) {
  override get message() {
    return `${this.field} is not a date: give ISO 8601, such as 2026-03-01`;
  }
}

export class NoWords extends Schema.TaggedError<NoWords>()("NoWords", {
  mode: Schema.Literal("words"),
}) {
  override get message() {
    return `Search by ${this.mode} needs a word in the query; it has none`;
  }
}

export class PageTooLarge extends Schema.TaggedError<PageTooLarge>()(
  "PageTooLarge",
  { conversationId: Schema.String }
) {
  override get message() {
    return `Conversation ${this.conversationId}: its details or a message's id are too large for a page.`;
  }
}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  conversationId: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  source: Schema.NullOr(SourceName),
}) {
  override get message() {
    if (this.messageId !== null) {
      return `Conversation ${this.conversationId} has no message ${this.messageId}`;
    }
    const from = this.source === null ? "" : `${this.source} `;
    return `No ${from}conversation ${this.conversationId} in the index: it may be newer than the last import`;
  }
}

export class MeaningUnavailable extends Schema.TaggedError<MeaningUnavailable>()(
  "MeaningUnavailable",
  {
    category: Schema.Literals([
      "router_failed",
      "vector_count_mismatch",
      "meaning_off",
      "model_missing",
      "model_mismatch",
    ]).annotate({
      description:
        "Why vector search could not run: router_failed, vector_count_mismatch, meaning_off, model_missing or model_mismatch.",
    }),
    reason: Schema.String,
  }
) {
  override get message() {
    return `Search by meaning is unavailable: ${this.reason}`;
  }
}

/** The source's worker (`chat-history-<source>`) is not running on the engine. */
export class NoSource extends Schema.TaggedError<NoSource>()("NoSource", {
  source: SourceName,
}) {
  override get message() {
    return `No source ${this.source} is running: its worker is chat-history-${this.source}`;
  }
}

/** The source cannot do this through the route it has; another route could, and it is named. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  {
    action: Action,
    route: Schema.String,
    source: SourceName,
    why: Schema.String,
  }
) {
  override get message() {
    return `${this.source} cannot ${this.action} a conversation through the route it has (${this.why}); it needs another route: ${this.route}`;
  }
}

/** A source could not import: no export to read, or one it cannot read. */
export class ImportFailed extends Schema.TaggedError<ImportFailed>()(
  "ImportFailed",
  {
    file: Schema.NullOr(Schema.String),
    reason: Schema.String,
    source: SourceName,
  }
) {
  override get message() {
    const what = this.file === null ? "" : ` ${this.file}`;
    return `${this.source} could not import${what}: ${this.reason}`;
  }
}

/**
 * An import the index does not hold open: it finished, a newer import of the same source
 * replaced it, forget-all emptied the index since it started, it sat unfinished for an hour, or the
 * worker restarted.
 */
export class ImportGone extends Schema.TaggedError<ImportGone>()("ImportGone", {
  importId: Schema.String,
}) {
  override get message() {
    return `Import ${this.importId} is not open: it finished, a newer import of the source replaced it, forget-all emptied the index since it started, or chat-history restarted`;
  }
}

/**
 * An export uploaded before the one last imported, or being imported: it can hold conversations
 * deleted since.
 */
export class OlderExport extends Schema.TaggedError<OlderExport>()(
  "OlderExport",
  { file: Schema.String, source: SourceName }
) {
  override get message() {
    return `${this.source}'s export ${this.file} was uploaded before the one last imported, or one being imported: importing it could bring back conversations deleted since. Only the person can bring it in, by uploading it again`;
  }
}
