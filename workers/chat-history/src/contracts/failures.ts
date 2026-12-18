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

/** The assistant itself offers no way to do this. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { action: Action, source: SourceName, why: Schema.String }
) {
  override get message() {
    return `${this.source} cannot ${this.action} a conversation: ${this.why}`;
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
 * An import the index no longer holds open: it finished, a newer import of the same source
 * replaced it, it sat unfinished for an hour, or the worker restarted.
 */
export class ImportGone extends Schema.TaggedError<ImportGone>()("ImportGone", {
  importId: Schema.String,
}) {
  override get message() {
    return `Import ${this.importId} is no longer open: it finished, a newer import of the source replaced it, or chat-history restarted`;
  }
}

/** The source tried the action in the assistant and could not, for a reason of its own. */
export class ActionFailed extends Schema.TaggedError<ActionFailed>()(
  "ActionFailed",
  { action: Action, reason: Schema.String, source: SourceName }
) {
  override get message() {
    return `${this.source} could not ${this.action} the conversation: ${this.reason}`;
  }
}

/**
 * Sending a conversation to others (a share link anyone holding it can open) waits for the
 * person to allow exactly this call, once. Until that approval is available on this engine,
 * every such call is refused here: no source is asked to share.
 */
export class NeedsPersonApproval extends Schema.TaggedError<NeedsPersonApproval>()(
  "NeedsPersonApproval",
  { action: Action, source: SourceName }
) {
  override get message() {
    return `${this.action} through ${this.source} needs the person to allow exactly this call, and that approval is not available here yet: nothing was shared`;
  }
}
