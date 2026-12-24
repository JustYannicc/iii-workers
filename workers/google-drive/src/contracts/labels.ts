// Google Workspace's labels on a file. Drive knows them by ids alone: their names are in another
// API, which this worker does not reach yet.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, closed } from "google-suite/asking";
import { fitted, whole } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";

import { fileOf, onFile } from "./asks.ts";
import { account, Failure, FileId, NextPage, PageInput } from "./common.ts";

/** A label on a file: its fields, each with its values as text. */
export const Label = Schema.Struct({
  fields: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String.annotate({
        description: "text, integer, dateString, selection or user.",
      }),
      values: Schema.Array(Schema.String).annotate({
        description:
          "The values as text: dates as YYYY-MM-DD, people as email addresses.",
      }),
    })
  ),
  id: Schema.String,
  revision_id: Schema.NullOr(Schema.String),
});

export const listLabels = defineFunction({
  ...reads,
  description:
    "Lists the labels on a file of a Google Drive account (Google Workspace labels), with their field values.",
  error: Failure,
  id: "google-drive::labels::list",
  input: Schema.Struct({
    account,
    file_id: FileId,
    ...PageInput(100, "100"),
  }),
  output: Schema.Struct({
    labels: Schema.Array(Label),
    next_page_token: NextPage,
  }),
});

const Values = Schema.optionalKey(Schema.Array(Schema.String));

const LabelField = Schema.Struct({
  dates: Values.annotate({ description: "As YYYY-MM-DD." }),
  field_id: Schema.String,
  integers: Values.annotate({ description: "Whole numbers, as text." }),
  selections: Values.annotate({ description: "Choice ids." }),
  texts: Values,
  unset: Schema.optionalKey(Schema.Boolean),
  users: Values.annotate({ description: "Email addresses." }),
});
const LabelChange = Schema.Struct({
  fields: Schema.optionalKey(Schema.Array(closed(LabelField))),
  label_id: Schema.String,
  remove: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Take the label off the file." })
  ),
}).check(
  Schema.makeFilter(
    (one) =>
      one.remove !== true ||
      one.fields === undefined ||
      "a label taken off has no fields to set"
  )
);

const listed = (what: string, values: readonly string[] | undefined) =>
  values === undefined ? [] : [`${what}${values.map(whole).join(", ")}`];

const fieldChange = (field: typeof LabelField.Type) => {
  const sets = [
    ...(field.unset === true ? ["emptied"] : []),
    ...listed("the text ", field.texts),
    ...listed("the number ", field.integers),
    ...listed("the day ", field.dates),
    ...listed("the choice ", field.selections),
    ...listed("the person ", field.users),
  ];
  return `field ${whole(field.field_id)} ${sets.length === 0 ? "as it is" : sets.join(" and ")}`;
};
const labelChange = (one: typeof LabelChange.Type) => {
  const label = `the label ${whole(one.label_id)}`;
  if (one.remove === true) {
    return `take off ${label} and what it says`;
  }
  return `put on ${label}${one.fields === undefined ? "" : `, ${one.fields.map(fieldChange).join(", ")}`}`;
};

export const { contract: modifyLabels, describe: describeModifyLabels } =
  asking({
    description:
      "Adds, changes or removes Google Workspace labels on a file of a Google Drive account, all or none. Answers the labels added or changed. What a label sets off is the organisation's own rule, which Drive does not say.",
    error: Failure,
    id: "google-drive::labels::modify",
    input: Schema.Struct({
      ...onFile,
      changes: Schema.Array(closed(LabelChange)).check(Schema.isMinLength(1)),
    }),
    line: (input) =>
      fitted(
        () =>
          `On ${fileOf(input)}, by the ids Google gives: ${input.changes.map(labelChange).join("; ")}. The organisation's rules for labels may act on that`,
        input.account
      ),
    output: Schema.Struct({ labels: Schema.Array(Label) }),
  });
