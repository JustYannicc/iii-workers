// Filters that decide who gets the person's mail or lose it later, on the person's approval of
// exactly that filter (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { createFilterLine, deleteFilterLine } from "./filter-lines.ts";
import { criteria, Criteria, doing, Filter } from "./filter-shapes.ts";
import { ConflictingChanges, LabelNotFound } from "./label-failures.ts";
import { service } from "./service.ts";

const { account } = service;

const NAMES =
  "by name as Gmail shows it, never by an id such as Label_12, which the person approving could not read";

const CREATE = { id: "gmail::filters::create-any" };
const CreateInput = Schema.Struct({
  ...criteria,
  ...doing,
  account,
  add_labels: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `Labels to add, ${NAMES}; TRASH and SPAM are the bin and Spam.`,
    })
  ),
  remove_labels: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `Labels to remove, ${NAMES}.`,
    })
  ),
});
export const createAnyFilter = defineFunction({
  title: "Create a filter that forwards or deletes",
  ...writes,
  ...CREATE,
  approvalDescribe: describeId(CREATE),
  description: `Adds a filter where gmail::filters::create refuses: one that forwards matching mail to an address, or puts it in the bin or in Spam. It acts on mail that arrives later. Google takes at most one label of the account's own in a filter. ${ASKS}`,
  error: Schema.Union([SendFailure, LabelNotFound, ConflictingChanges]),
  input: CreateInput.check(showsWhole(createFilterLine)),
  onBehalf: "sends",
  output: Filter,
});
export const describeCreateAnyFilter = describeContract({
  ...createAnyFilter,
  input: CreateInput,
});

const DELETE = { id: "gmail::filters::delete-forwarding" };
const Names = Schema.Array(Schema.String).annotate({
  description: `The labels, ${NAMES}, in the order gmail::filters::list gives their ids; empty for none.`,
});
const DeleteInput = Schema.Struct({
  account,
  add_labels: Names,
  criteria: Criteria.annotate({
    description:
      "What it matches, as gmail::filters::list gives it. The person reads all of the filter when approving, and nothing is deleted when it is otherwise.",
  }),
  forward: Schema.String.annotate({
    description: "The address it forwards to.",
  }),
  id: Id,
  remove_labels: Names,
});
export const deleteForwardingFilter = defineFunction({
  title: "Delete a filter that forwards mail",
  ...writes,
  ...DELETE,
  approvalDescribe: describeId(DELETE),
  description: `Deletes a filter that forwards mail. Its address may still get mail by another filter, or while all mail is forwarded to it. ${ASKS}`,
  error: SendFailure,
  input: DeleteInput.check(showsWhole(deleteFilterLine)),
  onBehalf: "sends",
  output: Schema.Struct({ before: Filter, id: Schema.String }),
});
export const describeDeleteForwardingFilter = describeContract({
  ...deleteForwardingFilter,
  input: DeleteInput,
});
