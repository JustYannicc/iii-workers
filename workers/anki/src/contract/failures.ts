/* oxlint-disable max-classes-per-file -- the ways a call fails, a few lines each, imported from one place. */
// Every typed failure of the worker's functions. The bridge to Anki's library sends them by tag
// with the same fields, so they decode straight into these classes.
import { Schema } from "effect";

/** Changes made here that the sync server does not have yet, per kind of record. */
export const Pending = Schema.Struct({
  cards: Schema.Int,
  config: Schema.Int.annotate({ description: "Collection settings" }),
  deck_config: Schema.Int,
  decks: Schema.Int,
  graves: Schema.Int.annotate({ description: "Deletions" }),
  notes: Schema.Int,
  notetypes: Schema.Int,
  revlog: Schema.Int.annotate({ description: "Reviews" }),
  tags: Schema.Int,
});

export class NotSetUp extends Schema.TaggedError<NotSetUp>()("NotSetUp", {
  setting: Schema.String,
}) {
  override get message() {
    return `The anki worker is not set up: set ${this.setting} in its settings`;
  }
}

export class RuntimeUnavailable extends Schema.TaggedError<RuntimeUnavailable>()(
  "RuntimeUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `Anki's library could not be run: ${this.reason}`;
  }
}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  kind: Schema.String,
  ref: Schema.String,
}) {
  override get message() {
    return `No ${this.kind} ${JSON.stringify(this.ref)}`;
  }
}

export class BadInput extends Schema.TaggedError<BadInput>()("BadInput", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export class DuplicateNote extends Schema.TaggedError<DuplicateNote>()(
  "DuplicateNote",
  { existing: Schema.Array(Schema.Int), field: Schema.String }
) {
  override get message() {
    return `A note of this type with the same ${this.field} exists (${this.existing.join(", ")}); pass allow_duplicate to add it anyway`;
  }
}

export class ChangedSince extends Schema.TaggedError<ChangedSince>()(
  "ChangedSince",
  { id: Schema.Int, modified: Schema.Int }
) {
  override get message() {
    return `Note ${this.id} changed since it was read (now modified ${this.modified}); read it again`;
  }
}

export class WouldForceFullSync extends Schema.TaggedError<WouldForceFullSync>()(
  "WouldForceFullSync",
  { operation: Schema.String, undone: Schema.Boolean }
) {
  override get message() {
    return `${this.operation} would make the next sync a full sync that overwrites one side, so it is refused${this.undone ? " and nothing is changed" : ", but could not be undone: sync stops until a person decides"}; make this change in Anki on a computer`;
  }
}

export class NotSyncedYet extends Schema.TaggedError<NotSyncedYet>()(
  "NotSyncedYet",
  {}
) {
  // oxlint-disable-next-line class-methods-use-this -- the same words for every such call.
  override get message() {
    return "The collection has not synced yet; call anki::sync first, so nothing written here can be lost to the first sync";
  }
}

export class FullSyncRequired extends Schema.TaggedError<FullSyncRequired>()(
  "FullSyncRequired",
  { direction: Schema.Literals(["upload", "either"]), pending: Pending }
) {
  override get message() {
    return this.direction === "upload"
      ? "The sync server holds no collection; anki::sync::full-upload sends this one (dry run first)"
      : "The sync server asks for a full sync and this collection has changes it lacks; nothing was overwritten. anki::sync::full-download takes the server's copy (its dry run says what would be lost)";
  }
}

export class SyncFailed extends Schema.TaggedError<SyncFailed>()("SyncFailed", {
  auth: Schema.Boolean,
  reason: Schema.String,
}) {
  override get message() {
    return `Sync failed: ${this.reason}`;
  }
}

export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  bytes: Schema.Int,
  limit: Schema.Int,
}) {
  override get message() {
    return `${this.bytes} bytes is more than the ${this.limit} the worker hands over in one call (setting maxFileMegabytes)`;
  }
}

export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** It could not be taken back whole, so another function does it, which asks the person. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call",
  }),
}) {
  override get message() {
    return `Nothing was changed: this could not be taken back whole. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/**
 * What the call would change is no longer what the person approving it read about. Nothing was
 * changed. It holds none of their words, since a failure ends up in traces.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    what: Schema.Literals([
      "cards",
      "changes",
      "deck",
      "files",
      "note_type",
      "notes",
      "preset",
      "tags",
    ]),
  }
) {
  override get message() {
    return `The ${this.what.replace("_", " ")} the call names changed since its preview: nothing was changed here. Read the preview again and ask again.`;
  }
}

/** Every way a call can fail; each function's description says which ones it meets. */
export const AnkiFailure = Schema.Union([
  NotSetUp,
  RuntimeUnavailable,
  NotFound,
  BadInput,
  DuplicateNote,
  ChangedSince,
  WouldForceFullSync,
  NotSyncedYet,
  FullSyncRequired,
  SyncFailed,
  TooLarge,
  NotOffered,
  AsksFirst,
  NotWhatWasApproved,
]);
export type Failure = typeof AnkiFailure.Type;
