// Projects: made, changed, put away and deleted, the archived ones, and who shares one. What can be
// taken back runs (`onBehalf: "nobody_else"`), though others in a shared project may notice it.
// Archiving with projects below, which cannot be brought back whole, unarchiving a workspace's,
// which others then see again, and deleting run only on the person's approval of exactly that call
// (`onBehalf: "sends"`).
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { AsksFirst } from "./asks-first.ts";
import {
  account,
  ById,
  changesSomething,
  Color,
  cursor,
  Done,
  EMPTY_UNSAID,
  Failure,
  HANDS_BACK,
  limit,
  nameNow,
  optional,
  replaced,
  SendFailure,
} from "./fields.ts";
import { Collaborator, NextCursor, Project } from "./shapes.ts";

const looks = {
  color: optional(Color, "The project's color."),
  description: optional(Schema.String, "Notes about the project."),
  is_favorite: optional(
    Schema.Boolean,
    "Whether it is among the person's favorites."
  ),
  view_style: optional(
    Schema.Literals(["list", "board", "calendar", "table"]),
    "How the project is shown."
  ),
};

const Named = Schema.Struct({
  account,
  id: Id,
  name_now: nameNow("project"),
});

/** A project with every project below it, all of which go where it goes. */
const WithSubProjects = Schema.Struct({
  ...Named.fields,
  sub_projects: Schema.Array(Schema.String).annotate({
    description:
      "The name of every project below it, at any depth, empty when there is none: parent_id in todoist::projects::list says which they are, and for a deletion in todoist::projects::list-archived too. The person reads them when approving, and nothing changes when they are others.",
  }),
});

export const createProject = defineFunction({
  description:
    "Makes a project of the person's own in a Todoist account; nobody else is in it.",
  error: Failure,
  id: "todoist::projects::create",
  input: Schema.Struct({
    ...looks,
    account,
    name: Schema.NonEmptyString,
    parent_id: optional(Id, "Makes it a sub-project of this project."),
  }),
  onBehalf: "nobody_else",
  output: Project,
});

export const updateProject = defineFunction({
  description: `Renames one project of a Todoist account or changes its notes, color, view or favorite; fields left out stay. Everyone in a shared project sees its name and notes. ${HANDS_BACK} ${EMPTY_UNSAID}`,
  error: Failure,
  id: "todoist::projects::update",
  input: Schema.Struct({
    ...looks,
    account,
    id: Id,
    name: optional(Schema.NonEmptyString, "The project's new name."),
  }).check(
    changesSomething(
      "name",
      "description",
      "color",
      "is_favorite",
      "view_style"
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Project.fields,
    before: replaced({
      description: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
});

const ARCHIVE_WHOLE = "todoist::projects::archive-whole";
const UNARCHIVE = "todoist::projects::unarchive";
const UNARCHIVE_SHARED = "todoist::projects::unarchive-shared";

export const archiveProject = defineFunction({
  description: `Archives one project of a Todoist account that has no project below it and is below none, a workspace's for everyone in it; ${UNARCHIVE} brings it back, and ${UNARCHIVE_SHARED} a workspace's. One with projects below it, or that is below another and would lose its place, fails with AsksFirst, changing nothing: ${ARCHIVE_WHOLE} does that. When Todoist's list does not tell what is below it, nothing is changed either.`,
  error: Schema.Union([Failure, AsksFirst]),
  id: "todoist::projects::archive",
  input: ById,
  onBehalf: "nobody_else",
  output: Project,
});

export const archiveWholeProject = defineFunction({
  approvalDescribe: describeId({ id: ARCHIVE_WHOLE }),
  description:
    "Archives one project of a Todoist account, a sub-project too, with every project below it. todoist::projects::unarchive brings back one at a time, without its place below another, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: ARCHIVE_WHOLE,
  input: WithSubProjects,
  onBehalf: "sends",
  output: Project,
});

export const unarchiveProject = defineFunction({
  description: `Brings one archived personal project of a Todoist account back, for the person alone and without what was below it: it becomes a project below no other, and the projects archived with it stay archived. A workspace's, which others would see again, and one Todoist does not say it of, fail with AsksFirst, changing nothing: ${UNARCHIVE_SHARED} does that.`,
  error: Schema.Union([Failure, AsksFirst]),
  id: UNARCHIVE,
  input: ById,
  onBehalf: "nobody_else",
  output: Project,
});

export const unarchiveSharedProject = defineFunction({
  approvalDescribe: describeId({ id: UNARCHIVE_SHARED }),
  description:
    "Brings one archived project of a workspace back in a Todoist account. Others see it again, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: UNARCHIVE_SHARED,
  input: Schema.Struct({
    ...Named.fields,
    visibility_now: Schema.Literals([
      "restricted",
      "team",
      "public",
      "unknown",
    ]).annotate({
      description:
        "Who sees it once it is back: access.visibility of todoist::projects::get, or unknown when Todoist gives none. The person reads it when approving, and nothing changes when it is another.",
    }),
  }),
  onBehalf: "sends",
  output: Project,
});

export const deleteProject = defineFunction({
  approvalDescribe: describeId({ id: "todoist::projects::delete" }),
  description:
    "Deletes one project of a Todoist account for good, with every project below it and all their sections and tasks, for everyone they are shared with. Todoist deletes a workspace's project only for its admin and only once it is archived. It runs only after the person approves exactly this call. An account connected before this right was asked for has to sign in again: SignInRequired carries the link. To put a project away, use todoist::projects::archive.",
  error: SendFailure,
  id: "todoist::projects::delete",
  input: WithSubProjects,
  onBehalf: "sends",
  output: Done,
});

export const listArchivedProjects = defineFunction({
  description: "Lists the archived projects of a Todoist account.",
  error: Failure,
  id: "todoist::projects::list-archived",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    projects: Schema.Array(Project),
  }),
  readOnly: true,
});

export const listCollaborators = defineFunction({
  description:
    "Lists who one project of a Todoist account is shared with: each one's name, email and id.",
  error: Failure,
  id: "todoist::collaborators::list",
  input: Schema.Struct({ account, cursor, limit, project_id: Id }),
  output: Schema.Struct({
    collaborators: Schema.Array(Collaborator),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeArchiveWholeProject =
  describeContract(archiveWholeProject);
export const describeUnarchiveSharedProject = describeContract(
  unarchiveSharedProject
);
export const describeDeleteProject = describeContract(deleteProject);
