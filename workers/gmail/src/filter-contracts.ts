import { Id } from "connect/service";
import { toolFailures } from "connect/tool-contract";
// Filters: what Gmail does to a message as it arrives, by who sent it, its subject or a search.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { HANDS_BACK, RunFailure } from "./asks.ts";
import {
  createAnyFilter,
  deleteForwardingFilter,
} from "./filter-asks-contracts.ts";
import { criteria, doing, Filter } from "./filter-shapes.ts";
import { ConflictingChanges, LabelNotFound } from "./label-failures.ts";
import { service } from "./service.ts";

const { account, Failure } = service;

export const listFilters = defineFunction({
  title: "List mail filters",
  ...reads,
  description:
    "Lists the filters of a Gmail account: what each matches as mail arrives, and the labels it adds or removes.",
  error: Schema.Union([Failure, ...toolFailures]),
  id: "gmail::filters::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    filters: Schema.Array(Filter),
    incomplete: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Google's tools do not show forwarding or whether chats are excluded. Check the filters in Gmail.",
      })
    ),
  }),
});

export const createFilter = defineFunction({
  title: "Create a mail filter",
  ...writes,
  description: `Adds a filter to a Gmail account: every message that arrives and matches (from, to, subject, a Gmail search, size, attachments) is archived, marked read, starred or labelled. It acts on mail that arrives later, not on mail already there. One that forwards, or puts mail in the bin or in Spam, fails with AsksFirst, changing nothing: ${createAnyFilter.id} adds it.`,
  error: Schema.Union([RunFailure, LabelNotFound, ConflictingChanges]),
  id: "gmail::filters::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...criteria,
    ...doing,
    account,
    add_labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Labels to add, by id or by name as Gmail shows it.",
      })
    ),
    remove_labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Labels to remove, by id or by name.",
      })
    ),
  }),
  output: Filter,
});

export const deleteFilter = defineFunction({
  title: "Delete a mail filter",
  ...writes,
  description: `Deletes a filter of a Gmail account. Messages it already labelled keep their labels. ${HANDS_BACK} One that forwards mail fails with AsksFirst, changing nothing: ${deleteForwardingFilter.id} deletes it.`,
  error: RunFailure,
  id: "gmail::filters::delete",
  keeps:
    "It hands back the whole filter as before, from which gmail::filters::create or ::create-any makes it again; no mail is touched.",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({ before: Filter, id: Schema.String }),
});
