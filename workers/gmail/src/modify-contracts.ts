/* oxlint-disable max-classes-per-file -- the failures are one-line tagged classes. */
// Changing messages and conversations: archive, read or unread, star, trash, labels.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

const { account, Failure } = service;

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

const Labels = (what: string) =>
  Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `Labels to ${what}, by id (INBOX, Label_12) or by name as Gmail shows it.`,
    })
  );

const changes = {
  account,
  add_labels: Labels("add"),
  archive: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true takes it out of the inbox; false puts it back.",
    })
  ),
  read: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true marks it read; false unread.",
    })
  ),
  category: Schema.optionalKey(
    Schema.Literals([
      "primary",
      "social",
      "promotions",
      "updates",
      "forums",
    ]).annotate({ description: "Move it to this inbox tab." })
  ),
  important: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true marks it important (Gmail's importance marker); false not.",
    })
  ),
  remove_labels: Labels("remove"),
  spam: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true reports it as spam and moves it to Spam; false reports it not spam and puts it back in the inbox.",
    })
  ),
  starred: Schema.optionalKey(Schema.Boolean),
  trash: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true moves it to the trash, where Gmail deletes it after 30 days; false takes it out.",
    })
  ),
};

const Changed = Schema.Struct({
  added_label_ids: Schema.Array(Schema.String),
  ids: Schema.Array(Schema.String),
  removed_label_ids: Schema.Array(Schema.String),
  trashed: Schema.NullOr(Schema.Boolean).annotate({
    description: "true moved to the trash, false out of it, null untouched.",
  }),
});

const ModifyFailure = Schema.Union([
  Failure,
  LabelNotFound,
  ConflictingChanges,
]);

export const modifyMessages = defineFunction({
  ...writes,
  description:
    "Changes messages of a Gmail account: archive, mark read or unread, star, mark important, move to an inbox tab, report spam or not spam, move to or out of the trash, add or remove labels by id or name.",
  error: ModifyFailure,
  id: "gmail::messages::modify",
  input: Schema.Struct({
    ...changes,
    ids: Schema.Array(Id)
      .check(Schema.isMinLength(1), Schema.isMaxLength(1000))
      .annotate({ description: "The messages, up to 1000." }),
  }),
  output: Changed,
});

export const modifyThreads = defineFunction({
  ...writes,
  description:
    "Changes whole conversations of a Gmail account, every message in them: archive, mark read or unread, star, mark important, move to an inbox tab, report spam or not spam, move to or out of the trash, add or remove labels by id or name.",
  error: ModifyFailure,
  id: "gmail::threads::modify",
  input: Schema.Struct({
    ...changes,
    ids: Schema.Array(Id)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({ description: "The conversations (thread ids), up to 100." }),
  }),
  output: Changed,
});
