// Projects: made, changed, put away and deleted, the archived ones, and who shares one. What can be
// taken back runs (`onBehalf: "nobody_else"`), though others in a shared project may notice it.
// Archiving with projects below, which cannot be brought back whole, archiving a workspace's, which
// takes it away from others, unarchiving one, which others then see again, and deleting run only on
// the person's approval of exactly that call (`onBehalf: "sends"`).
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
  visibilityNow,
} from "./fields.ts";
import { Collaborator, NextCursor, Project } from "./shapes.ts";
import { whole } from "./words.ts";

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
const WithSubProjects = takesOnly(
  Schema.Struct({
    ...Named.fields,
    sub_projects: Schema.Array(Schema.String).annotate({
      description:
        "The name of every project below it, at any depth, empty when there is none: parent_id in todoist::projects::list says which they are, and for a deletion in todoist::projects::list-archived too. The person reads them when approving, and nothing changes when they are others.",
    }),
  })
);

export const createProject = defineFunction({
  title: "Create a project",
  description:
    "Makes a project of the person's own in a Todoist account; nobody else is in it.",
  error: Failure,
  id: "todoist::projects::create",
  input: takesOnly(
    Schema.Struct({
      ...looks,
      account,
      name: Schema.NonEmptyString,
      parent_id: optional(Id, "Makes it a sub-project of this project."),
    })
  ),
  onBehalf: "nobody_else",
  output: Project,
});

export const updateProject = defineFunction({
  title: "Change a project",
  description: `Renames one project of a Todoist account or changes its notes, color, view or favorite; fields left out stay. Everyone in a shared project sees its name and notes. ${HANDS_BACK} ${EMPTY_UNSAID}`,
  error: Failure,
  id: "todoist::projects::update",
  input: takesOnly(
    Schema.Struct({
      ...looks,
      account,
      id: Id,
      name: optional(Schema.NonEmptyString, "The project's new name."),
    })
  ).check(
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
      color: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      is_favorite: Schema.optionalKey(Schema.Boolean),
      name: Schema.optionalKey(Schema.String),
      view_style: Schema.optionalKey(Schema.String),
    }),
  }),
});

const ARCHIVE = "todoist::projects::archive";
const ARCHIVE_SHARED = "todoist::projects::archive-shared";
const ARCHIVE_WHOLE = "todoist::projects::archive-whole";
const UNARCHIVE = "todoist::projects::unarchive";
const UNARCHIVE_SHARED = "todoist::projects::unarchive-shared";

export const archiveProject = defineFunction({
  title: "Archive a project",
  description: `Archives one personal project of a Todoist account that has no project below it and is below none, for the person alone: others it is shared with keep it, and ${UNARCHIVE} brings it back. A workspace's, which would go away for others too, and one Todoist does not say it of, fail with AsksFirst, changing nothing: ${ARCHIVE_SHARED} does that. So does one with projects below it, or that is below another and would lose its place: ${ARCHIVE_WHOLE} does that. When Todoist's list does not tell what is below it, or others are below one it does not say whose it is, nothing is changed either.`,
  error: Schema.Union([Failure, AsksFirst]),
  id: ARCHIVE,
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Project,
});

/** The longest name, in quotes, that a line saying who loses the project has room for. */
const NAME_SHOWN = 108;

export const archiveSharedProject = defineFunction({
  title: "Archive a project others see",
  approvalDescribe: describeId({ id: ARCHIVE_SHARED }),
  description: `Archives one project of a workspace in a Todoist account. It goes away for everyone who sees it, Todoist tells its people, and ${UNARCHIVE_SHARED}, which brings it back, asks too, so it runs only after the person approves exactly this call. It refuses a personal project: ${ARCHIVE} puts that away for the person alone.`,
  error: SendFailure,
  id: ARCHIVE_SHARED,
  input: takesOnly(
    Schema.Struct({
      ...Named.fields,
      name_now: Named.fields.name_now.check(
        Schema.makeFilter(
          (name) =>
            whole(name).length <= NAME_SHOWN ||
            "the name is too long for the person to read whole, so this one has to be archived in Todoist"
        )
      ),
      visibility_now: visibilityNow("now"),
    })
  ),
  onBehalf: "sends",
  output: Project,
});

export const archiveWholeProject = defineFunction({
  title: "Archive a project and all below it",
  approvalDescribe: describeId({ id: ARCHIVE_WHOLE }),
  description: `Archives one personal project of a Todoist account, a sub-project too, with every project below it, for the person alone. ${UNARCHIVE} brings back one at a time, without its place below another, so it runs only after the person approves exactly this call. A workspace's project has none below it: this fails with AsksFirst for one, changing nothing, and ${ARCHIVE_SHARED} archives it.`,
  error: Schema.Union([SendFailure, AsksFirst]),
  id: ARCHIVE_WHOLE,
  input: WithSubProjects,
  onBehalf: "sends",
  output: Project,
});

export const unarchiveProject = defineFunction({
  title: "Bring back an archived project",
  description: `Brings one archived personal project of a Todoist account back, for the person alone and without what was below it: it becomes a project below no other, and the projects archived with it stay archived. One that is not archived is refused. A workspace's, which others would see again, and one Todoist does not say it of, fail with AsksFirst, changing nothing: ${UNARCHIVE_SHARED} does that.`,
  error: Schema.Union([Failure, AsksFirst]),
  id: UNARCHIVE,
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Project,
});

export const unarchiveSharedProject = defineFunction({
  title: "Bring back a project others see",
  approvalDescribe: describeId({ id: UNARCHIVE_SHARED }),
  description:
    "Brings one archived project of a workspace back in a Todoist account. Others see it again, so it runs only after the person approves exactly this call.",
  error: SendFailure,
  id: UNARCHIVE_SHARED,
  input: takesOnly(
    Schema.Struct({
      ...Named.fields,
      visibility_now: visibilityNow("once it is back"),
    })
  ),
  onBehalf: "sends",
  output: Project,
});

export const deleteProject = defineFunction({
  title: "Delete a project",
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
  title: "List archived projects",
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
  title: "List who shares a project",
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
export const describeArchiveSharedProject =
  describeContract(archiveSharedProject);
export const describeArchiveWholeProject =
  describeContract(archiveWholeProject);
export const describeUnarchiveSharedProject = describeContract(
  unarchiveSharedProject
);
export const describeDeleteProject = describeContract(deleteProject);
