/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Todoist account; without it the default account is used.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { accountRemoved } from "removed-accounts/contract";

import {
  account,
  ById,
  cursor,
  Done,
  DUE_BACK,
  EMPTY_UNSAID,
  Failure,
  HANDS_BACK,
  limit,
  optional,
  replaced,
  SendFailure,
  visibilityNow,
} from "./fields.ts";
import {
  Comment,
  Due,
  givenTo,
  Label,
  NextCursor,
  Project,
  Section,
  Task,
} from "./shapes.ts";

export {
  createProject,
  archiveProject,
  deleteProject,
  archiveSharedProject,
  archiveWholeProject,
  describeArchiveSharedProject,
  describeArchiveWholeProject,
  describeDeleteProject,
  describeUnarchiveSharedProject,
  listArchivedProjects,
  listCollaborators,
  unarchiveProject,
  unarchiveSharedProject,
  updateProject,
} from "./project-contracts.ts";
export {
  archiveSection,
  archiveWholeSection,
  createSection,
  deleteSection,
  describeArchiveWholeSection,
  describeDeleteSection,
  getSection,
  listArchivedSections,
  unarchiveSection,
  updateSection,
} from "./section-contracts.ts";
export {
  createLabel,
  deleteLabel,
  describeDeleteLabel,
  getLabel,
  updateLabel,
} from "./label-contracts.ts";
export {
  deleteComment,
  describeDeleteComment,
  describeUpdateComment,
  getComment,
  updateComment,
} from "./comment-contracts.ts";
export {
  createReminder,
  deleteReminder,
  describeDeleteReminder,
  getReminder,
  listReminders,
  NotTheirReminder,
  OtherKindOfReminder,
  updateReminder,
} from "./reminder-contracts.ts";
export {
  createFilter,
  deleteFilter,
  describeDeleteFilter,
  Filter,
  listFilters,
  updateFilter,
} from "./filter-contracts.ts";
export {
  assignTask,
  deleteTask,
  describeAssignTask,
  describeDeleteTask,
} from "./task-contracts.ts";
export {
  describeMoveShared,
  moveSharedTask,
  moveTask,
} from "./move-contracts.ts";
export { AsksFirst } from "./asks-first.ts";
export {
  lookAtTasks,
  taskEvent,
  TaskState,
  taskWatchStatus,
  unwatchTask,
  WatchedTask,
  watchTask,
} from "./task-watch-contracts.ts";
export { Failure, NotWhatWasApproved } from "./fields.ts";
export {
  Collaborator,
  Comment,
  Due,
  Label,
  Project,
  Reminder,
  Section,
  Task,
  page,
} from "./shapes.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NeedsPersonApproval } from "person-approval/contract";

const priority = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 1 })),
  "1 (normal) to 4 (urgent)."
);
const dueString = optional(
  Schema.String,
  "When it is due, as a person would write it: tomorrow at 9, every friday."
);
const dueDate = optional(
  Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)?$/u)
  ),
  "When it is due: a day such as 2026-12-24, or with a time such as 2026-12-24T09:00:00, in the person's own time zone, or in UTC when it ends in Z."
);
const labels = optional(Schema.Array(Schema.String), "Label names.");

export const listTasks = defineFunction({
  title: "List open tasks",
  description:
    "Lists open tasks of a Todoist account, optionally of one project, section or label, or matching a Todoist filter such as today | overdue.",
  error: Failure,
  id: "todoist::tasks::list",
  input: Schema.Struct({
    account,
    cursor,
    filter: optional(
      Schema.String,
      "A Todoist filter query, such as today | overdue or #Work & p1. When given, project_id, section_id and label are ignored."
    ),
    label: optional(Schema.String, "Only tasks with this label name."),
    limit,
    project_id: optional(Id, "Only tasks of this project."),
    section_id: optional(Id, "Only tasks of this section."),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    tasks: Schema.Array(Task),
  }),
  readOnly: true,
});

export const getTask = defineFunction({
  title: "Show a task",
  description: "Reads one task of a Todoist account by its id.",
  error: Failure,
  id: "todoist::tasks::get",
  input: ById,
  output: Task,
  readOnly: true,
});

// Todoist takes only a full date and time here; a bare day is refused before it is sent.
const instant = (description: string) =>
  Schema.String.check(
    Schema.isPattern(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u
    )
  ).annotate({ description });

export const listCompletedTasks = defineFunction({
  title: "List completed tasks",
  description:
    "Lists the tasks of a Todoist account completed between two moments, optionally of one project, section or parent task, or matching a Todoist filter. Todoist allows at most three months between since and until.",
  error: Failure,
  id: "todoist::tasks::list-completed",
  input: Schema.Struct({
    account,
    cursor,
    filter: optional(
      Schema.String,
      "A Todoist filter query the completed tasks must also match, such as #Work."
    ),
    limit,
    parent_id: optional(Id, "Only sub-tasks of this task."),
    project_id: optional(Id, "Only tasks of this project."),
    section_id: optional(Id, "Only tasks of this section."),
    since: instant(
      "Completed at or after this moment, as a date and time such as 2026-12-01T00:00:00Z."
    ),
    until: instant(
      "Completed before this moment, as a date and time such as 2026-12-08T00:00:00Z."
    ),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    tasks: Schema.Array(Task),
  }),
  readOnly: true,
});

const newTask = {
  account,
  content: Schema.NonEmptyString.annotate({
    description: "The task's title.",
  }),
  description: optional(Schema.String, "Longer notes under the title."),
  due_date: dueDate,
  due_string: dueString,
  labels,
  parent_id: optional(Id, "Makes it a sub-task of this task."),
  priority,
  project_id: optional(Id, "The project to put it in."),
  section_id: optional(Id, "The section to put it in."),
};

export const createTask = defineFunction({
  title: "Add a task",
  description:
    "Creates a task in a Todoist account. Without project_id it lands in the Inbox. In a shared project its members see it; nobody is told.",
  error: Failure,
  id: "todoist::tasks::create",
  input: takesOnly(Schema.Struct(newTask)),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Task.fields, ...givenTo }),
});

const taskChanges = {
  account,
  content: optional(Schema.NonEmptyString, "The task's new title."),
  description: optional(Schema.String, "The new notes under the title."),
  due_date: dueDate,
  due_string: dueString,
  id: Id,
  labels,
  priority,
};

export const updateTask = defineFunction({
  title: "Change a task",
  description: `Changes fields of one task of a Todoist account. Fields left out stay as they are; labels replaces the whole list. In a shared project its members see the change; nobody is told. ${HANDS_BACK} ${EMPTY_UNSAID}`,
  error: Failure,
  id: "todoist::tasks::update",
  input: takesOnly(Schema.Struct(taskChanges)),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Task.fields,
    ...givenTo,
    before: replaced({
      content: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      due: optional(
        Schema.NullOr(Due),
        `When it was due. ${DUE_BACK} null when it was not due: that goes back as due_string no date.`
      ),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      priority: Schema.optionalKey(Schema.Int),
    }),
  }),
});

/** A completed task, or one that repeats and moved on to its next date. */
const Closed = Schema.Struct({
  ...Done.fields,
  before: optional(
    Schema.Struct({ due: Due }),
    `Only for a recurring task, which moved to its next date: when it was due. todoist::tasks::reopen does not bring that back, todoist::tasks::update does. ${DUE_BACK}`
  ),
});

export const closeTask = defineFunction({
  title: "Complete a task",
  description:
    "Completes one task of a Todoist account. A recurring task moves to its next date instead, and its old one comes back as before. In a shared project it refuses a task somebody else made, assigned or has, and one with sub-tasks, since Todoist may tell them: todoist::tasks::close-shared is for those.",
  error: Failure,
  id: "todoist::tasks::close",
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Closed,
});

export const reopenTask = defineFunction({
  title: "Reopen a task",
  description:
    "Reopens a completed task of a Todoist account. In a shared project it refuses a task somebody else made, assigned or has, and a sub-task, since Todoist may tell them: todoist::tasks::reopen-shared is for those. The tasks above it come back too, and its section when that is archived: in a shared project for everyone.",
  error: Failure,
  id: "todoist::tasks::reopen",
  input: takesOnly(ById),
  onBehalf: "nobody_else",
  output: Done,
});

export const listProjects = defineFunction({
  title: "List projects",
  description: "Lists the projects of a Todoist account.",
  error: Failure,
  id: "todoist::projects::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    projects: Schema.Array(Project),
  }),
  readOnly: true,
});

export const getProject = defineFunction({
  title: "Show a project",
  description: "Reads one project of a Todoist account by its id.",
  error: Failure,
  id: "todoist::projects::get",
  input: ById,
  output: Project,
  readOnly: true,
});

export const listSections = defineFunction({
  title: "List sections",
  description:
    "Lists the sections of a Todoist account, of one project or of all of them.",
  error: Failure,
  id: "todoist::sections::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    project_id: optional(
      Id,
      "Only sections of this project; all projects when left out."
    ),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    sections: Schema.Array(Section),
  }),
  readOnly: true,
});

export const listLabels = defineFunction({
  title: "List labels",
  description:
    "Lists the personal labels of a Todoist account: the names tasks can carry and filters can name with @.",
  error: Failure,
  id: "todoist::labels::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({
    labels: Schema.Array(Label),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const listComments = defineFunction({
  title: "List comments",
  description:
    "Lists the comments on one task or one project of a Todoist account. Give exactly one of task_id and project_id.",
  error: Failure,
  id: "todoist::comments::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    project_id: optional(Id, "The project whose comments to list."),
    task_id: optional(Id, "The task whose comments to list."),
  }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

const newComment = {
  account,
  content: Schema.NonEmptyString,
  project_id: optional(Id, "The project to comment on."),
  task_id: optional(Id, "The task to comment on."),
};
const oneOfBoth = Schema.makeFilter(
  (input: { readonly project_id?: string; readonly task_id?: string }) =>
    (input.project_id === undefined) !== (input.task_id === undefined) ||
    "give exactly one of task_id and project_id"
);

export const createComment = defineFunction({
  title: "Write a comment",
  description:
    "Adds a comment to one task or one project of a Todoist account. Give exactly one of task_id and project_id. It refuses a shared project and its tasks: todoist::comments::create-shared is for those.",
  error: Failure,
  id: "todoist::comments::create",
  input: takesOnly(Schema.Struct(newComment)).check(oneOfBoth),
  onBehalf: "nobody_else",
  output: Comment,
});

// The same where somebody else may be told. Each is a function of its own, since an approval gate
// knows which function is called and not with what. The person reads the title and the name the call
// gives, so the worker checks them against Todoist before it does anything.
const Shared = Schema.Union([Failure, NeedsPersonApproval]);
const title = Schema.NonEmptyString.annotate({
  description:
    "The task's title as todoist::tasks::get gives it, for the person approving the call. Another title is refused.",
});
const projectName = Schema.NonEmptyString.annotate({
  description:
    "The project's name as todoist::projects::get gives it, for the person approving the call. Another name is refused.",
});
const SharedById = takesOnly(
  Schema.Struct({
    account,
    id: Id,
    project_name: projectName,
    title,
  })
);

const CLOSE_SHARED = { id: "todoist::tasks::close-shared" };
export const closeSharedTask = defineFunction({
  title: "Complete a task others see",
  ...CLOSE_SHARED,
  approvalDescribe: describeId(CLOSE_SHARED),
  description:
    "Completes one task in a shared project of a Todoist account, with its sub-tasks, where Todoist may tell whoever made, assigned or has them. A recurring task moves to its next date instead, leaving those below it as they are, and its old one comes back as before. It runs only after the person approves exactly this call.",
  error: Shared,
  input: SharedById,
  onBehalf: "sends",
  output: Closed,
});
export const describeCloseShared = describeContract(closeSharedTask);

const REOPEN_SHARED = { id: "todoist::tasks::reopen-shared" };
export const reopenSharedTask = defineFunction({
  title: "Reopen a task others see",
  ...REOPEN_SHARED,
  approvalDescribe: describeId(REOPEN_SHARED),
  description:
    "Reopens a completed task in a shared project of a Todoist account, with the tasks above it and its section when that is archived, where Todoist may tell whoever made, assigned or has them. It runs only after the person approves exactly this call.",
  error: Shared,
  input: SharedById,
  onBehalf: "sends",
  output: Done,
});
export const describeReopenShared = describeContract(reopenSharedTask);

const COMMENT_SHARED = { id: "todoist::comments::create-shared" };
export const createSharedComment = defineFunction({
  title: "Write a comment others see",
  ...COMMENT_SHARED,
  approvalDescribe: describeId(COMMENT_SHARED),
  description:
    "Adds a comment to a shared project of a Todoist account or to a task in one, where everyone who sees the project can read it, in a public one maybe anyone with its link, and Todoist may tell everyone in it. Give exactly one of task_id and project_id. It runs only after the person approves exactly this call.",
  error: SendFailure,
  input: takesOnly(
    Schema.Struct({
      ...newComment,
      project_name: projectName,
      title: optional(
        Schema.NonEmptyString,
        "With task_id: the task's title as todoist::tasks::get gives it, for the person approving the call. Another title is refused."
      ),
      visibility_now: visibilityNow("now"),
    })
  ).check(
    oneOfBoth,
    Schema.makeFilter(
      (input: { readonly task_id?: string; readonly title?: string }) =>
        (input.task_id === undefined) === (input.title === undefined) ||
        "give title with task_id, and only then"
    )
  ),
  onBehalf: "sends",
  output: Comment,
});
export const describeCommentShared = describeContract(createSharedComment);

/** `todoist::on-task-changed`: one task created, changed, completed or deleted. Ids only. */
export const TaskChange = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected account the task belongs to.",
  }),
  at: Schema.String.annotate({
    description: "When it happened, as Todoist recorded it (RFC 3339).",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: an event can come twice, so act once per event_id.",
  }),
  kind: Schema.Literals([
    "created",
    "changed",
    "completed",
    "deleted",
  ]).annotate({
    description:
      "created, completed and deleted say what happened; changed is anything else (edited, moved, rescheduled, reopened).",
  }),
  project_id: Schema.optionalKey(Id),
  task_id: Id,
});
export type TaskChange = typeof TaskChange.Type;

export const taskChanged = defineFunction({
  description:
    "Called by todoist once per task created, changed, completed or deleted across all connected accounts. Observe it and filter on input.account, input.kind or input.project_id. Only todoist calls it. Read it with `todoist::tasks::get` { id: task_id, account }.",
  id: "todoist::on-task-changed",
  input: TaskChange,
  output: TaskChange,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("todoist");
