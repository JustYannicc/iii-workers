// One change made on many issues at once. A call can name more issues than a line has room for, so the
// line then says how many and in which projects, and every call runs only once the person was shown all of it.
import { quoted, whole, wholeId, wholeList } from "atlassian";
import type { LineOf } from "atlassian";

import {
  EDITED,
  editsOf,
  FIELDS,
  isCustom,
  ISSUES,
  issuesIn,
  projectsIn,
  wrongIn,
} from "../bulk-edit.ts";
import type { Edit } from "../bulk-edit.ts";
import { beforeBulkEdit, bulkNames } from "../names/bulk-edit.ts";
import { asks } from "../names/reads.ts";
import { MANY, mailingMany } from "./issues.ts";
import type { JiraMarks } from "./refusing.ts";

type Call = LineOf<keyof typeof bulkNames>;

/** How many projects stand by their keys; more are counted. */
const PROJECTS = 3;
const onIssues = ({ counted, given, most, names }: Call) => {
  const keys = issuesIn(given);
  if (!counted) {
    const had = names("had");
    const titles = names("issues");
    return keys
      .map((key, at) => {
        const values = had
          .filter((said) => said.startsWith(`${key} `))
          .map((said) => whole(said.slice(said.indexOf(": ") + 2)));
        return `${wholeId(key)} ${quoted(titles[at] ?? "", most)}${values.length === 0 ? "" : ` (now ${values.join(", ")})`}`;
      })
      .join(", ");
  }
  const projects = projectsIn(given);
  return `${keys.length} ${keys.length === 1 ? "issue" : "issues"} of ${projects.length > PROJECTS ? `${projects.length} projects` : projects.join(", ")}`;
};

/** Every change of a call, in words; custom fields by name and id, since two can share a name. */
const changesOf = (call: Call) => {
  const edits = editsOf(call.given) ?? [];
  const choices = edits.flatMap((edit) =>
    edit.kind === "choice" && edit.option !== undefined ? [edit.field] : []
  );
  /** By its id, never by its place: the line then has each value on its own field. */
  const nameOf = (field: string) =>
    call
      .names("fields")
      .find((said) => said.startsWith(`${field}: `))
      ?.slice(field.length + 2) ?? "";
  const fieldOf = (field: string) =>
    isCustom(field)
      ? `${quoted(nameOf(field), call.most)} (id ${field.replace("customfield_", "")})`
      : "the due date";
  const said = (edit: Edit): string => {
    if (edit.kind === "labels") {
      return `${edit.isAdded ? "add" : "take off"} the ${edit.labels.length === 1 ? "label" : "labels"} ${wholeList(edit.labels)}`;
    }
    if (edit.kind === "priority") {
      return `set the priority to ${whole(call.name("priority"))}`;
    }
    if (edit.kind === "assignee") {
      return `assign to ${call.holder(edit.person)}, who may be told`;
    }
    const chosen = call.names("choices")[choices.indexOf(edit.field)];
    const choice = chosen === undefined ? undefined : whole(chosen);
    const value = edit.kind === "date" ? edit.date : choice;
    return value === undefined
      ? `empty ${fieldOf(edit.field)}`
      : `set ${fieldOf(edit.field)} to ${value}`;
  };
  const all = edits.map(said).join(", ");
  return `${all.slice(0, 1).toUpperCase()}${all.slice(1)}`;
};

const KINDS = [
  "datePickerFields",
  "labelsFields",
  "priority",
  "singleSelectClearableUserPickerFields",
  "singleSelectFields",
].map((kind) => `${EDITED}.${kind}`);

export const bulkEdit: JiraMarks = {
  "api::submit-bulk-edit": {
    asks: asks({
      counts: true,
      names: bulkNames,
      said: [...KINDS, FIELDS, ISSUES, MANY],
      says: (call) =>
        `${changesOf(call)}, on ${onIssues(call)}, ${mailingMany(call)}`,
      tooMuch: "change fewer fields at once",
    }),
    before: beforeBulkEdit,
    mark: "sends",
    others: "jira::api::edit-issue changes other fields, issue by issue",
    note: "The same change on up to 100 issues, for a few kinds of field: labels added or taken off, the priority, the assignee, one option of a custom field, and a date, day first by Atlassian's text (05-01-2027 is 5 January). No real Jira has shown yet that it reads the date so: once the task is complete, read the dates of the issues again. It cannot take the assignee off, nor replace or clear all labels. before says of each issue what it had, its id, by which the task speaks of it, and in already the labels that were there or missing before.",
    refusedFor: wrongIn,
    why: "The watchers of all these issues are mailed.",
    without: {
      [`${EDITED}.issueType`]: "jira::api::submit-bulk-move changes the type",
      [`${EDITED}.status`]:
        "jira::api::submit-bulk-transition moves issues to another status",
    },
  },
};
