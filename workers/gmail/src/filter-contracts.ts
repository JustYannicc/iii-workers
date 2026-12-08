// Filters: what Gmail does to a message as it arrives, by who sent it, its subject or a search.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { ConflictingChanges, LabelNotFound } from "./modify-contracts.ts";
import { service } from "./service.ts";

const { account, Failure } = service;

const text = (description: string) =>
  Schema.optionalKey(Schema.String.annotate({ description }));

const criteria = {
  exclude_chats: Schema.optionalKey(Schema.Boolean),
  from: text("The sender's name or address, or part of it."),
  has_attachment: Schema.optionalKey(Schema.Boolean),
  negated_query: text("A Gmail search the message must not match."),
  query: text(
    "A Gmail search the message must match, as in Gmail's search box."
  ),
  size: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Bytes of the whole message, with size_comparison.",
    })
  ),
  size_comparison: Schema.optionalKey(Schema.Literals(["larger", "smaller"])),
  subject: text("A phrase in the subject."),
  to: text("A recipient's name or address (To, Cc or Bcc), or part of it."),
};

export const Filter = Schema.Struct({
  add_label_ids: Schema.Array(Schema.String),
  criteria: Schema.Struct({
    exclude_chats: Schema.NullOr(Schema.Boolean),
    from: Schema.NullOr(Schema.String),
    has_attachment: Schema.NullOr(Schema.Boolean),
    negated_query: Schema.NullOr(Schema.String),
    query: Schema.NullOr(Schema.String),
    size: Schema.NullOr(Schema.Int),
    size_comparison: Schema.NullOr(Schema.String),
    subject: Schema.NullOr(Schema.String),
    to: Schema.NullOr(Schema.String),
  }),
  forward: Schema.NullOr(Schema.String).annotate({
    description: "Where the filter forwards messages to.",
  }),
  id: Schema.String,
  remove_label_ids: Schema.Array(Schema.String),
});

export const listFilters = defineFunction({
  ...reads,
  description:
    "Lists the filters of a Gmail account: what each matches as mail arrives, and the labels it adds or removes.",
  error: Failure,
  id: "gmail::filters::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ filters: Schema.Array(Filter) }),
});

export const createFilter = defineFunction({
  ...writes,
  description:
    "Adds a filter to a Gmail account: every message that arrives and matches (from, to, subject, a Gmail search, size, attachments) is archived, marked read, starred or labelled. It acts on mail that arrives later, not on mail already there.",
  error: Schema.Union([Failure, LabelNotFound, ConflictingChanges]),
  id: "gmail::filters::create",
  input: Schema.Struct({
    ...criteria,
    account,
    add_labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Labels to add, by id or by name as Gmail shows it.",
      })
    ),
    archive: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Skip the inbox." })
    ),
    forward: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Forward matching mail to this address. It must already be a verified forwarding address of the account (gmail::settings::forwarding-addresses::list); adding one is done in Gmail.",
      })
    ),
    mark_read: Schema.optionalKey(Schema.Boolean),
    remove_labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Labels to remove, by id or by name.",
      })
    ),
    star: Schema.optionalKey(Schema.Boolean),
  }),
  output: Filter,
});

export const deleteFilter = defineFunction({
  ...writes,
  description:
    "Deletes a filter of a Gmail account. Messages it already labelled keep their labels.",
  error: Failure,
  id: "gmail::filters::delete",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({ id: Schema.String }),
});
