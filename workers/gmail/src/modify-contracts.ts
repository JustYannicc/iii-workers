// Changing messages and conversations: archive, read or unread, star, trash, labels.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { RunFailure } from "./asks.ts";
import {
  ConflictingChanges,
  LabelNotFound,
  OnlyDrafts,
} from "./label-failures.ts";
import { Outcomes } from "./outcomes.ts";
import { service } from "./service.ts";
import { reportSpam } from "./spam-contracts.ts";

const { account } = service;

/** Up to so many at once: each is looked at first, so that whatever is changed can be undone. */
const AT_MOST = 100;
const BEFORE = `Up to ${AT_MOST} at once. before says which messages had each label before, so that it can be undone; ids in unknown may have changed all the same. Drafts take no labels: they are left out, and an id that is nothing else is in not_changed as OnlyDrafts.`;
const NOT_SPAM = `Spam, by spam: true or as a label, fails with AsksFirst, changing nothing: ${reportSpam.id} does that.`;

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
      description: `false reports it not spam and puts it back in the inbox. true is not taken here: ${reportSpam.id} does that.`,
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

const Ids = (what: string) =>
  Schema.Array(Id)
    .check(Schema.isMinLength(1), Schema.isMaxLength(AT_MOST))
    .annotate({
      description: `${what}, up to ${AT_MOST}; call again for the rest.`,
    });

const Changed = Schema.Struct({
  added_label_ids: Schema.Array(Schema.String),
  before: Schema.Array(
    Schema.Struct({
      label_id: Schema.String,
      message_ids: Schema.Array(Schema.String),
    })
  ).annotate({
    description:
      "Which messages had each label just before: every label this added or removed, TRASH when it moved them to or out of the trash, and any other Gmail gave or took with that, such as INBOX. To undo it, put each label back on its messages and take it off the others.",
  }),
  ...Outcomes,
  removed_label_ids: Schema.Array(Schema.String),
  trashed: Schema.NullOr(Schema.Boolean).annotate({
    description: "true moved to the trash, false out of it, null untouched.",
  }),
});

const ModifyFailure = Schema.Union([
  RunFailure,
  LabelNotFound,
  ConflictingChanges,
  OnlyDrafts,
]);

export const modifyMessages = defineFunction({
  title: "Archive, star or label messages",
  ...writes,
  description: `Changes messages of a Gmail account: archive, mark read or unread, star, mark important, move to an inbox tab, report not spam, move to or out of the trash, add or remove labels by id or name. ${BEFORE} ${NOT_SPAM}`,
  error: ModifyFailure,
  id: "gmail::messages::modify",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...changes,
    ids: Ids("The messages"),
  }),
  output: Changed,
});

export const modifyThreads = defineFunction({
  title: "Archive, star or label conversations",
  ...writes,
  description: `Changes whole conversations of a Gmail account, every message in them, drafts aside: archive, mark read or unread, star, mark important, move to an inbox tab, report not spam, move to or out of the trash, add or remove labels by id or name. ${BEFORE} ${NOT_SPAM}`,
  error: ModifyFailure,
  id: "gmail::threads::modify",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...changes,
    ids: Ids("The conversations (thread ids)"),
  }),
  output: Changed,
});
