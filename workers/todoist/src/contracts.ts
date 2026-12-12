/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Todoist account; without it the default account is used.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { todoist } from "./service.ts";
import {
  Comment,
  Label,
  NextCursor,
  Project,
  Section,
  Task,
} from "./shapes.ts";

export { Comment, Due, Label, Project, Section, Task, page } from "./shapes.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Todoist function can fail with. The first two say what a person has to do. */
export const { Failure } = todoist;
const { account } = todoist;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const cursor = optional(
  Schema.String,
  "next_cursor of the previous page, to read the page after it."
);
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most items to return, 50 unless given."
);
const ById = Schema.Struct({ account, id: Id });

const priority = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 1 })),
  "1 (normal) to 4 (urgent)."
);
const dueString = optional(
  Schema.String,
  "When it is due, as a person would write it: tomorrow at 9, every friday."
);
const dueDate = optional(Schema.String, "When it is due, as YYYY-MM-DD.");
const labels = optional(Schema.Array(Schema.String), "Label names.");

export const listTasks = defineFunction({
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

export const createTask = defineFunction({
  description:
    "Creates a task in a Todoist account. Without project_id it lands in the Inbox.",
  error: Failure,
  id: "todoist::tasks::create",
  input: Schema.Struct({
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
  }),
  output: Task,
});

export const updateTask = defineFunction({
  description:
    "Changes fields of one task of a Todoist account. Fields left out stay as they are.",
  error: Failure,
  id: "todoist::tasks::update",
  input: Schema.Struct({
    account,
    content: optional(Schema.NonEmptyString, "The task's new title."),
    description: optional(Schema.String, "The new notes under the title."),
    due_date: dueDate,
    due_string: dueString,
    id: Id,
    labels,
    priority,
  }),
  output: Task,
});

const Done = Schema.Struct({ id: Id });

export const closeTask = defineFunction({
  description:
    "Completes one task of a Todoist account. A recurring task moves to its next date instead.",
  error: Failure,
  id: "todoist::tasks::close",
  input: ById,
  output: Done,
});

export const reopenTask = defineFunction({
  description: "Reopens a completed task of a Todoist account.",
  error: Failure,
  id: "todoist::tasks::reopen",
  input: ById,
  output: Done,
});

export const deleteTask = defineFunction({
  description:
    "Deletes one task of a Todoist account for good, with its sub-tasks. To finish a task, use todoist::tasks::close.",
  error: Failure,
  id: "todoist::tasks::delete",
  input: ById,
  output: Done,
});

export const listProjects = defineFunction({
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
  description: "Reads one project of a Todoist account by its id.",
  error: Failure,
  id: "todoist::projects::get",
  input: ById,
  output: Project,
  readOnly: true,
});

export const listSections = defineFunction({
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

export const createComment = defineFunction({
  description:
    "Adds a comment to one task or one project of a Todoist account. Give exactly one of task_id and project_id.",
  error: Failure,
  id: "todoist::comments::create",
  input: Schema.Struct({
    account,
    content: Schema.NonEmptyString,
    project_id: optional(Id, "The project to comment on."),
    task_id: optional(Id, "The task to comment on."),
  }),
  output: Comment,
});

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
    "Called by todoist once per task created, changed, completed or deleted in the account its settings name. Observe it and filter on input.kind or input.project_id; read the task with todoist::tasks::get. Only todoist calls it.",
  id: "todoist::on-task-changed",
  input: TaskChange,
  output: TaskChange,
  private: true,
});
