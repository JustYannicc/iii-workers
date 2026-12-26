// What a bulk edit changes, read out of Atlassian's body for it: labels added or taken off, the priority,
// who has the issues, one choice of a custom field, and a date. Any other kind of field, and a call that
// does not say it exactly so, is no edit here, since no line could tell the person what it does.
import { textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { DateTime, Option, Schema } from "effect";

/** How many issues one call takes: as many as Jira reads at once for their titles. */
const MOST = 100;
const KEY = /^(?<project>[A-Z][A-Z0-9_]*)-\d+$/u;
export const EDITED = "body.editedFieldsInput";
export const ISSUES = "body.selectedIssueIdsOrKeys";
export const FIELDS = "body.selectedActions";
export const issuesIn = (given: Given) =>
  textsAt(given, "body", "selectedIssueIdsOrKeys");
/** The keys of the projects its issues are in, each once. */
export const projectsIn = (given: Given) => [
  ...new Set(
    issuesIn(given).flatMap((key) => KEY.exec(key)?.groups?.project ?? [])
  ),
];

const Custom = Schema.String.check(Schema.isPattern(/^customfield_\d+$/u));
export const isCustom = Schema.is(Custom);
/** Jira refuses a label with a space in it. */
const Label = Schema.String.check(Schema.isPattern(/^\S+$/u));
/** The option that stands for none. */
export const NONE = -1;
/** Who Jira gives an issue to when it chooses by itself. */
const AUTOMATIC = "-1";
const Edited = Schema.Struct({
  datePickerFields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        date: Schema.Struct({ formattedDate: Schema.String }),
        fieldId: Schema.Union([Schema.Literal("duedate"), Custom]),
      })
    )
  ),
  labelsFields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        bulkEditMultiSelectFieldOption: Schema.Literals(["ADD", "REMOVE"]),
        fieldId: Schema.Literal("labels"),
        labels: Schema.Array(Schema.Struct({ name: Label })).check(
          Schema.isMinLength(1)
        ),
      })
    )
  ),
  priority: Schema.optionalKey(
    Schema.Struct({ priorityId: Schema.NonEmptyString })
  ),
  singleSelectClearableUserPickerFields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fieldId: Schema.Literal("assignee"),
        user: Schema.Struct({ accountId: Schema.NonEmptyString }),
      })
    )
  ),
  singleSelectFields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fieldId: Custom,
        option: Schema.Struct({ optionId: Schema.Int }),
      })
    )
  ),
});
const readEdited = Schema.decodeUnknownOption(Edited, {
  onExcessProperty: "error",
});

const DATE = /^(?<day>\d{2})-(?<month>\d{2})-(?<year>\d{4})$/u;
/** A date as Atlassian wants it here, day first, with its month in words; undefined for none there is. */
const dateSaid = (written: string) => {
  const { day, month, year } = DATE.exec(written)?.groups ?? {};
  const iso = `${year}-${month}-${day}`;
  return DateTime.make(iso).pipe(
    Option.filter((date) => DateTime.formatIsoDateUtc(date) === iso),
    Option.map(
      DateTime.formatUtc({
        day: "numeric",
        locale: "en-GB",
        month: "long",
        year: "numeric",
      })
    ),
    Option.getOrUndefined
  );
};

/** One field a call changes, and how. */
export type Edit =
  | {
      readonly field: string;
      readonly kind: "labels";
      readonly isAdded: boolean;
      readonly labels: readonly string[];
    }
  | { readonly field: string; readonly kind: "priority" }
  | {
      readonly field: string;
      readonly kind: "assignee";
      readonly person: string;
    }
  | {
      readonly field: string;
      readonly kind: "choice";
      /** Undefined where the field is emptied. */
      readonly option: number | undefined;
    }
  | {
      readonly field: string;
      readonly kind: "date";
      readonly date: string | undefined;
    };

/** Each field a call changes, in one order; undefined when it says something else, or not exactly that. */
export const editsOf = (given: Given): readonly Edit[] | undefined => {
  const edited = Option.getOrUndefined(
    readEdited(valueAt(given, ...EDITED.split(".")))
  );
  if (edited === undefined) {
    return;
  }
  const dates = (edited.datePickerFields ?? []).map(
    ({ date: { formattedDate }, fieldId }) => ({
      date: formattedDate === "" ? undefined : dateSaid(formattedDate),
      field: fieldId,
      isRead: formattedDate === "" || dateSaid(formattedDate) !== undefined,
      kind: "date" as const,
    })
  );
  const people = (edited.singleSelectClearableUserPickerFields ?? []).map(
    ({ fieldId, user }) => ({
      field: fieldId,
      kind: "assignee" as const,
      person: user.accountId,
    })
  );
  if (
    dates.some(({ isRead }) => !isRead) ||
    people.some(({ person }) => person === AUTOMATIC)
  ) {
    return;
  }
  return [
    ...(edited.labelsFields ?? []).map(
      ({ bulkEditMultiSelectFieldOption: how, fieldId, labels }) => ({
        field: fieldId,
        isAdded: how === "ADD",
        kind: "labels" as const,
        labels: labels.map(({ name }) => name),
      })
    ),
    ...(edited.priority === undefined
      ? []
      : [{ field: "priority", kind: "priority" as const }]),
    ...people,
    ...(edited.singleSelectFields ?? []).map(({ fieldId, option }) => ({
      field: fieldId,
      kind: "choice" as const,
      option: option.optionId === NONE ? undefined : option.optionId,
    })),
    ...dates.map(({ date, field, kind }) => ({ date, field, kind })),
  ];
};
export const fieldsIn = (given: Given) =>
  (editsOf(given) ?? []).map(({ field }) => field);
/** Its custom fields, in the order of `fieldsIn`. */
export const customsIn = (given: Given) =>
  fieldsIn(given).filter((field) => isCustom(field));
/** The choices a call gives, each by its id. */
export const choicesIn = (given: Given) =>
  (editsOf(given) ?? []).flatMap((edit) =>
    edit.kind === "choice" && edit.option !== undefined ? [edit.option] : []
  );

/** The fields that get a value in place of the one there is; labels are only added or taken off. */
export const replacedIn = (given: Given) =>
  (editsOf(given) ?? []).filter(({ kind }) => kind !== "labels");
/** Each issue of a call with each field it replaces, in one order: `PROJ-1 priority`. */
export const placesIn = (given: Given) =>
  issuesIn(given).flatMap((key) =>
    replacedIn(given).map(({ field }) => `${key} ${field}`)
  );
/** The labels a call adds, and those it takes off. */
export const labelsIn = (given: Given, isAdded: boolean) =>
  (editsOf(given) ?? []).flatMap((edit) =>
    edit.kind === "labels" && edit.isAdded === isAdded ? edit.labels : []
  );

const isEachOnce = (all: readonly string[]) => new Set(all).size === all.length;
const isSame = (these: readonly string[], others: readonly string[]) =>
  JSON.stringify(these.toSorted()) === JSON.stringify(others.toSorted());
/**
 * Which of `names.<name>` does not begin with what it is of. The person reads each beside that, so it has
 * to stand in its own place.
 */
const astrayIn = (given: Given, name: string, places: readonly string[]) => {
  const said = textsAt(given, "names", name);
  const astray = places.findIndex(
    (place, at) => said[at]?.startsWith(`${place}: `) === false
  );
  return astray === -1
    ? undefined
    : `names.${name}[${astray}] has to begin with "${places[astray]}: "`;
};
/** Why a call is refused whatever its names are; undefined when it says all it changes. */
export const wrongIn = (given: Given): string | undefined => {
  const issues = issuesIn(given);
  if (
    issues.length === 0 ||
    issues.length > MOST ||
    !isEachOnce(issues) ||
    !issues.every((key) => KEY.test(key))
  ) {
    return `${ISSUES} has to name 1 to ${MOST} issues by their keys (PROJ-1), each once`;
  }
  const edits = editsOf(given);
  if (edits === undefined || edits.length === 0) {
    return `${EDITED} takes only labels without spaces to ADD or REMOVE, a priority, an assignee, one option of a custom field (-1: none) and a date as dd-mm-yyyy ("": none); for others: jira::api::edit-issue`;
  }
  if (edits.filter(({ kind }) => kind === "labels").length > 1) {
    return "labels to add and labels to take off have to be two calls";
  }
  const fields = fieldsIn(given);
  if (
    !isEachOnce(fields) ||
    !isSame(fields, textsAt(given, "body", "selectedActions"))
  ) {
    return `${FIELDS} has to name the fields of ${EDITED}, and each has to stand there once`;
  }
  return (
    astrayIn(given, "had", placesIn(given)) ??
    astrayIn(given, "fields", customsIn(given))
  );
};
