/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Saved filters: the person's own views of their tasks, which nobody else sees. A workspace's
// shared filters are another thing at Todoist and are not here.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutName,
  line,
  takesOnly,
} from "person-approval/line";

import {
  account,
  ById,
  changesSomething,
  Color,
  Done,
  Failure,
  HANDS_BACK,
  nameNow,
  optional,
  OwnFailure,
  replaced,
  SendFailure,
} from "./fields.ts";

export const Filter = Schema.Struct({
  color: Schema.String,
  description: Schema.optionalKey(Schema.String),
  id: Id,
  is_favorite: Schema.Boolean,
  name: Schema.String,
  query: Schema.String.annotate({
    description: "What todoist::tasks::list takes as filter.",
  }),
});

const looks = {
  color: optional(Color, "The filter's color."),
  description: optional(Schema.String, "Notes about the filter."),
  is_favorite: optional(
    Schema.Boolean,
    "Whether it is among the person's favorites."
  ),
};

const query = Schema.NonEmptyString.annotate({
  description: "A Todoist filter query, such as today | overdue or #Work & p1.",
});

export const listFilters = defineFunction({
  title: "List saved filters",
  description:
    "Lists the saved filters of a Todoist account, each with the query that todoist::tasks::list takes as filter.",
  error: Failure,
  id: "todoist::filters::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ filters: Schema.Array(Filter) }),
  readOnly: true,
});

export const createFilter = defineFunction({
  title: "Save a filter",
  description:
    "Saves a filter in a Todoist account. How many a person can have depends on their Todoist plan.",
  error: Failure,
  id: "todoist::filters::create",
  input: takesOnly(
    Schema.Struct({
      ...looks,
      account,
      name: Schema.NonEmptyString,
      query,
    })
  ),
  onBehalf: "nobody_else",
  output: Done,
});

export const updateFilter = defineFunction({
  title: "Change a filter",
  description: `Changes one saved filter of a Todoist account; fields left out stay. ${HANDS_BACK}`,
  error: OwnFailure,
  id: "todoist::filters::update",
  input: takesOnly(
    Schema.Struct({
      ...looks,
      account,
      id: Id,
      name: optional(Schema.NonEmptyString, "The filter's new name."),
      query: Schema.optionalKey(query),
    })
  ).check(
    changesSomething("name", "query", "description", "color", "is_favorite")
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Done.fields,
    before: replaced({
      color: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      is_favorite: Schema.optionalKey(Schema.Boolean),
      name: Schema.optionalKey(Schema.String),
      query: Schema.optionalKey(Schema.String),
    }),
  }),
});

/** What a deletion takes, and the line the person approving it reads. */
export const filterDeletion = asked(
  Schema.Struct({ ...ById.fields, name_now: nameNow("filter") }),
  ({ account: of, id, name_now }) =>
    approvalLine(
      line`Delete your saved Todoist filter ${cutName(name_now)} for good; the tasks it showed stay`,
      { account: of, id }
    )
);

export const deleteFilter = defineFunction({
  title: "Delete a filter",
  approvalDescribe: describeId({ id: "todoist::filters::delete" }),
  description:
    "Deletes one saved filter of a Todoist account for good, once the person approved exactly this call; the tasks it showed stay.",
  error: SendFailure,
  id: "todoist::filters::delete",
  input: filterDeletion.input,
  onBehalf: "deletes_for_good",
  output: Done,
});

/** What the person approving a deletion reads; it changes nothing. */
export const describeDeleteFilter = describeContract({
  ...deleteFilter,
  input: filterDeletion.described,
});
