// Sections. Everyone in a shared project sees them, and what can be taken back runs
// (`onBehalf: "nobody_else"`). Archiving one completes its open tasks, which stay completed when it
// comes back, and deleting one takes its tasks away for good: both run only on the person's approval
// of exactly that call (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { AsksFirst } from "./asks-first.ts";
import {
  account,
  ById,
  changesSomething,
  cursor,
  Done,
  Failure,
  HANDS_BACK,
  limit,
  nameNow,
  optional,
  replaced,
  SendFailure,
} from "./fields.ts";
import { NextCursor, Section } from "./shapes.ts";

export const getSection = defineFunction({
  title: "Show a section",
  description: "Reads one section of a Todoist account by its id.",
  error: Failure,
  id: "todoist::sections::get",
  input: ById,
  output: Section,
  readOnly: true,
});

export const listArchivedSections = defineFunction({
  title: "List archived sections",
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
  title: "Add a section",
  description:
    "Adds a section to one project of a Todoist account, for everyone in it.",
  error: Failure,
  id: "todoist::sections::create",
  input: takesOnly(
    Schema.Struct({
      account,
      description: optional(Schema.String, "Notes about the section."),
      name: Schema.NonEmptyString,
      project_id: Id,
    })
  ),
  onBehalf: "nobody_else",
  output: Section,
});

export const updateSection = defineFunction({
  title: "Change a section",
  description: `Renames one section of a Todoist account or changes its notes, for everyone in the project; fields left out stay. ${HANDS_BACK}`,
  error: Failure,
  id: "todoist::sections::update",
  input: takesOnly(
    Schema.Struct({
      account,
      description: optional(
        Schema.String,
        "The new notes about the section; empty for none."
      ),
      id: Id,
      name: optional(Schema.NonEmptyString, "The section's new name."),
    })
  ).check(changesSomething("name", "description")),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Section.fields,
    before: replaced({
      description: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

const ARCHIVE_WHOLE = "todoist::sections::archive-whole";
const UNARCHIVE = "todoist::sections::unarchive";

/** An archived section, and what archiving it did to the tasks in it. */
const Archived = Schema.Struct({
  ...Section.fields,
  completed_tasks: Schema.Array(
    Schema.Struct({ content: Schema.String, id: Id })
  ).annotate({
    description:
      "The tasks that were open in it, which archiving completes. They stay completed when it is unarchived: todoist::tasks::reopen opens each again.",
  }),
});

export const archiveSection = defineFunction({
  title: "Archive a section without open tasks",
  description: `Archives one section of a Todoist account that has no open tasks in it, for everyone in the project; ${UNARCHIVE} brings it back. Archiving completes open tasks, and they do not come back with the section, so with any in it this fails with AsksFirst, changing nothing: ${ARCHIVE_WHOLE} does that.`,
  error: Schema.Union([Failure, AsksFirst]),
  id: "todoist::sections::archive",
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Section,
});

export const archiveWholeSection = defineFunction({
  title: "Archive a section with its open tasks",
  approvalDescribe: describeId({ id: ARCHIVE_WHOLE }),
  description:
    "Archives one section of a Todoist account with open tasks in it, for everyone in the project. Its open tasks are completed and stay completed when it is unarchived, and Todoist may tell whoever made, assigned or has them, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: ARCHIVE_WHOLE,
  input: takesOnly(
    Schema.Struct({
      ...ById.fields,
      name_now: nameNow("section"),
      open_tasks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "How many open tasks are in it, those below others included: todoist::tasks::list with its project_id says which, by section_id and parent_id. The person reads it when approving, and nothing changes when it is another number.",
      }),
    })
  ),
  onBehalf: "sends",
  output: Archived,
});

export const unarchiveSection = defineFunction({
  title: "Bring back an archived section",
  description:
    "Brings one archived section of a Todoist account back, for everyone in the project. The tasks that archiving it completed stay completed: todoist::tasks::reopen opens each again.",
  error: Failure,
  id: UNARCHIVE,
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Section,
});

export const deleteSection = defineFunction({
  title: "Delete a section and its tasks",
  approvalDescribe: describeId({ id: "todoist::sections::delete" }),
  description:
    "Deletes one section of a Todoist account for good, with all its tasks, completed ones too, for everyone the project is shared with. It runs only after the person approves exactly this call. To put it away, use todoist::sections::archive, or todoist::sections::archive-whole when it has open tasks.",
  error: SendFailure,
  id: "todoist::sections::delete",
  input: takesOnly(
    Schema.Struct({ ...ById.fields, name_now: nameNow("section") })
  ),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeArchiveWholeSection =
  describeContract(archiveWholeSection);
export const describeDeleteSection = describeContract(deleteSection);
