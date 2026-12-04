/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures are one-line classes. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Todoist account; without it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import {
  AccountLabel,
  AccountNotFound,
  ServiceUnavailable,
  SignInRequired,
} from "signalbox-connect/contracts";

export class TodoistRefused extends Schema.TaggedError<TodoistRefused>()(
  "TodoistRefused",
  { reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `Todoist answered HTTP ${this.status}: ${this.reason}`;
  }
}

/**
 * Todoist answered, and the answer was not what this worker knows. For anything that changes
 * Todoist the change may have happened: look before sending it again.
 */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  { reason: Schema.String }
) {
  override get message() {
    return `Todoist's answer could not be read, though the request reached it and may have taken effect: ${this.reason}`;
  }
}

/** What any Todoist function can fail with. The first two say what a person has to do. */
export const Failure = Schema.Union([
  AccountNotFound,
  SignInRequired,
  ServiceUnavailable,
  TodoistRefused,
  UnexpectedAnswer,
]);

const account = Schema.optionalKey(
  AccountLabel.annotate({
    description:
      "Which connected Todoist account to use, such as work. Leave out for the default account.",
  })
);
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

// Todoist's ids are letters and digits. Anything else could be read as part of the address.
const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u));
const cursor = optional(
  Schema.String,
  "next_cursor of the previous page, to read the page after it."
);
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most items to return, 50 unless given."
);
const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last page.",
});

/** One page of a list, as Todoist returns it. */
export const page = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ next_cursor: NextCursor, results: Schema.Array(item) });

const ById = Schema.Struct({ account, id: Id });

export const Due = Schema.Struct({
  date: Schema.String.annotate({
    description: "The day, or the day and time, such as 2026-12-24.",
  }),
  is_recurring: Schema.optionalKey(Schema.Boolean),
  string: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "As a person wrote it, such as every monday.",
    })
  ),
  timezone: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const Task = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  checked: Schema.Boolean.annotate({ description: "Whether it is completed." }),
  completed_at: Schema.NullOr(Schema.String),
  content: Schema.String.annotate({ description: "The task's title." }),
  description: Schema.String,
  due: Schema.NullOr(Due),
  id: Id,
  labels: Schema.Array(Schema.String),
  parent_id: Schema.NullOr(Id),
  priority: Schema.Int.annotate({
    description: "1 (normal) to 4 (urgent).",
  }),
  project_id: Id,
  section_id: Schema.NullOr(Id),
  updated_at: Schema.NullOr(Schema.String),
});

export const Project = Schema.Struct({
  description: Schema.String,
  id: Id,
  inbox_project: Schema.optionalKey(Schema.Boolean),
  is_archived: Schema.Boolean,
  is_favorite: Schema.Boolean,
  is_shared: Schema.Boolean,
  name: Schema.String,
  parent_id: Schema.optionalKey(Schema.NullOr(Id)),
});

export const Comment = Schema.Struct({
  content: Schema.optionalKey(Schema.String),
  id: Id,
  posted_at: Schema.NullOr(Schema.String),
  posted_uid: Schema.NullOr(Schema.String),
});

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
});

export const getTask = defineFunction({
  description: "Reads one task of a Todoist account by its id.",
  error: Failure,
  id: "todoist::tasks::get",
  input: ById,
  output: Task,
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
});

export const getProject = defineFunction({
  description: "Reads one project of a Todoist account by its id.",
  error: Failure,
  id: "todoist::projects::get",
  input: ById,
  output: Project,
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
