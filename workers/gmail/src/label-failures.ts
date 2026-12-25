/* oxlint-disable max-classes-per-file -- a few failures, a few lines each. */
// What can be wrong with the labels a call names. Nothing was changed then.
import { Schema } from "effect";

/** A label named that is not one of the account's. Nothing was changed. */
export class LabelNotFound extends Schema.TaggedError<LabelNotFound>()(
  "LabelNotFound",
  { label: Schema.String }
) {
  // The label stays in its field: a failure's message lands on the wide event.
  // oxlint-disable-next-line class-methods-use-this -- the message must not read the label.
  override get message() {
    return "A label named is not one of the account's (label says which); nothing was changed. gmail::labels::list lists them.";
  }
}

/** One call would both add and remove a label (archive: true with spam: false, say). */
export class ConflictingChanges extends Schema.TaggedError<ConflictingChanges>()(
  "ConflictingChanges",
  { label_ids: Schema.Array(Schema.String) }
) {
  // The labels stay in their field: a failure's message lands on the wide event.
  // oxlint-disable-next-line class-methods-use-this -- the message must not read the labels.
  override get message() {
    return "The changes asked for would both add and remove the same label (label_ids says which); nothing was changed.";
  }
}

/** A message is a draft, or a conversation holds nothing else: drafts take no labels. */
export class OnlyDrafts extends Schema.TaggedError<OnlyDrafts>()("OnlyDrafts", {
  id: Schema.String,
}) {
  override get message() {
    return `Nothing was changed: ${this.id} is a draft, or a conversation of drafts alone, and Gmail puts no labels on drafts.`;
  }
}
