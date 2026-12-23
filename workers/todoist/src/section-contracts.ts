// Sections. Everyone in a shared project sees them, and every change but a deletion can be taken
// back, so those run (`onBehalf: "nobody_else"`). Deleting one takes its tasks away for good, for
// everyone: only on the person's approval of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  account,
  ById,
  changesSomething,
  cursor,
  Done,
  Failure,
  limit,
  nameNow,
  optional,
  SendFailure,
} from "./fields.ts";
import { NextCursor, Section } from "./shapes.ts";

export const getSection = defineFunction({
  description: "Reads one section of a Todoist account by its id.",
  error: Failure,
  id: "todoist::sections::get",
  input: ById,
  output: Section,
  readOnly: true,
});

export const listArchivedSections = defineFunction({
  description:
    "Lists the archived sections of one project of a Todoist account, the last archived first.",
  error: Failure,
  id: "todoist::sections::list-archived",
  input: Schema.Struct({ account, cursor, limit, project_id: Id }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    sections: Schema.Array(Section),
  }),
  readOnly: true,
});

export const createSection = defineFunction({
  description:
    "Adds a section to one project of a Todoist account, for everyone in it.",
  error: Failure,
  id: "todoist::sections::create",
  input: Schema.Struct({
    account,
    description: optional(Schema.String, "Notes about the section."),
    name: Schema.NonEmptyString,
    project_id: Id,
  }),
  onBehalf: "nobody_else",
  output: Section,
});

export const updateSection = defineFunction({
  description:
    "Renames one section of a Todoist account or changes its notes, for everyone in the project; fields left out stay.",
  error: Failure,
  id: "todoist::sections::update",
  input: Schema.Struct({
    account,
    description: optional(Schema.String, "The new notes about the section."),
    id: Id,
    name: optional(Schema.NonEmptyString, "The section's new name."),
  }).check(changesSomething("name", "description")),
  onBehalf: "nobody_else",
  output: Section,
});

export const archiveSection = defineFunction({
  description:
    "Archives one section of a Todoist account, for everyone in the project; todoist::sections::unarchive brings it back.",
  error: Failure,
  id: "todoist::sections::archive",
  input: ById,
  onBehalf: "nobody_else",
  output: Section,
});

export const unarchiveSection = defineFunction({
  description:
    "Brings one archived section of a Todoist account back, for everyone in the project.",
  error: Failure,
  id: "todoist::sections::unarchive",
  input: ById,
  onBehalf: "nobody_else",
  output: Section,
});

export const deleteSection = defineFunction({
  approvalDescribe: describeId({ id: "todoist::sections::delete" }),
  description:
    "Deletes one section of a Todoist account for good, with all its tasks, for everyone the project is shared with. It runs only after the person approves exactly this call. To put it away, use todoist::sections::archive.",
  error: SendFailure,
  id: "todoist::sections::delete",
  input: Schema.Struct({ ...ById.fields, name_now: nameNow("section") }),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a deletion reads; approval-gate calls it. It changes nothing. */
export const describeDeleteSection = describeContract(deleteSection);
