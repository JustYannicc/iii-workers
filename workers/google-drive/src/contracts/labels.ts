// Google Workspace's labels on a file. Drive knows them by ids alone: their names are in another
// API, which this worker does not reach yet.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, closed } from "google-suite/asking";
import { fitted, whole } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";

import { clearest, fileOf, onFile } from "./asks.ts";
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
    "Lists the labels on a file of a Google Drive account (Google Workspace labels), with their field values. A person Drive gives no address for is not among them, and google-drive::labels::modify refuses to change such a label.",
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

const Values = Schema.optionalKey(
  Schema.Array(Schema.String).check(Schema.isMinLength(1))
);

/** https://developers.google.com/workspace/drive/api/reference/rest/v3/files/modifyLabels */
const LabelField = Schema.Struct({
  dates: Values.annotate({ description: "As YYYY-MM-DD." }),
  field_id: Schema.String,
  goes: Schema.Array(Schema.String).annotate({
    description:
      "What the field says now and not once this is done, each value as google-drive::labels::list gives it; [] when nothing goes. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
  integers: Values.annotate({ description: "Whole numbers, as text." }),
  selections: Values.annotate({ description: "Choice ids." }),
  texts: Values,
  unset: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Empty the field; it goes without values.",
    })
  ),
  users: Values.annotate({ description: "Email addresses." }),
}).check(
  Schema.makeFilter(
    ({ dates, integers, selections, texts, unset, users }) =>
      unset !== true ||
      [dates, integers, selections, texts, users].every(
        (values) => values === undefined
      ) ||
      "unset empties the field, so it goes without values"
  )
);
/** What goes is read of the file as it is, so nothing is changed twice in one call. */
const once = (ids: readonly string[]) => new Set(ids).size === ids.length;
const LabelChange = Schema.Struct({
  fields: Schema.optionalKey(Schema.Array(closed(LabelField))),
  goes: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description:
      "With remove, and only with it: every value the label's fields say now, as google-drive::labels::list gives them; [] when they say nothing. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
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
  ),
  Schema.makeFilter(
    (one) =>
      (one.remove === true) === (one.goes !== undefined) ||
      "goes says what a label taken off says now; of a field that is set it stands beside the field"
  ),
  Schema.makeFilter(
    ({ fields = [] }) =>
      once(fields.map(({ field_id }) => field_id)) ||
      "each field of a label once"
  )
);

/** Ways to say it, the clearest first: the next one when ids and values leave no room for it. */
const WORDS = [
  {
    by: ", by the ids Google gives",
    off: "take off the label ",
    on: "put on the label ",
    rules: "The organisation's rules for labels may act on that",
  },
  {
    by: "",
    off: "take off label ",
    on: "label ",
    rules: "Rules for labels may act on it",
  },
] as const;
type Words = (typeof WORDS)[number];

/** Values, each whole: one of them may be a person. */
const listed = (what: string, values: readonly string[] | undefined) =>
  values === undefined ? [] : [`${what}${values.map(whole).join(", ")}`];

const fieldChange = (field: typeof LabelField.Type) => {
  const values = [
    ...listed("the text ", field.texts),
    ...listed("the number ", field.integers),
    ...listed("the day ", field.dates),
    ...listed("the choice ", field.selections),
    ...listed("the person ", field.users),
  ];
  const kept = field.unset === true ? "emptied" : "as it is";
  const setting =
    values.length === 0 ? kept : `becomes ${values.join(" and ")}`;
  return [
    `field ${whole(field.field_id)} ${setting}`,
    ...(field.goes.length === 0 ? [] : listed("NO LONGER ", field.goes)),
  ].join(", ");
};
const labelChange = (one: typeof LabelChange.Type, words: Words) => {
  const id = whole(one.label_id);
  if (one.goes !== undefined) {
    return `${words.off}${id}, ${one.goes.length === 0 ? "which says nothing" : listed("and with it ", one.goes).join("")}`;
  }
  return `${words.on}${id}${one.fields === undefined ? "" : `, ${one.fields.map(fieldChange).join(", ")}`}`;
};

export const { contract: modifyLabels, describe: describeModifyLabels } =
  asking({
    description:
      "Adds, changes or removes Google Workspace labels on a file of a Google Drive account, all or none. What is given for a field takes the place of everything it says: to add a person to a field, give those it has too, and say in goes what the field no longer says. Answers the labels added or changed, and in before those the call names as they were. What a label sets off is the organisation's own rule, which Drive does not say.",
    error: Failure,
    id: "google-drive::labels::modify",
    input: Schema.Struct({
      ...onFile,
      changes: Schema.Array(closed(LabelChange)).check(
        Schema.isMinLength(1),
        Schema.makeFilter(
          (changes) =>
            once(changes.map(({ label_id }) => label_id)) || "each label once"
        )
      ),
    }),
    // Whoever stays in a field has to be given again, so a field of several people may not fit at all.
    instead: ({ changes }) =>
      changes.length > 1 || (changes[0]?.fields?.length ?? 0) > 1
        ? "change one label, and one field of it, in a call"
        : "the person changes this one in Google Drive",
    line: (input) =>
      clearest(
        WORDS.map((words) =>
          fitted(
            () =>
              `On ${fileOf(input)}${words.by}: ${input.changes.map((one) => labelChange(one, words)).join("; ")}. ${words.rules}`,
            input.account
          )
        )
      ),
    output: Schema.Struct({
      before: Schema.Array(Label).annotate({
        description:
          "The labels the call names that were on the file, as they were, to set them back with.",
      }),
      labels: Schema.Array(Label),
    }),
  });
