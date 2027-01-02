/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The things Todoist hands back, with the fields this worker stands behind. Todoist sends more;
// whatever is not named here is dropped when an answer is decoded.
import { Id } from "connect/service";
import { Schema } from "effect";

export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last page.",
});

/** One page of a list, as Todoist returns it. */
export const page = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ next_cursor: NextCursor, results: Schema.Array(item) });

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

export const TaskAnswer = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  checked: Schema.Boolean.annotate({ description: "Whether it is completed." }),
  completed_at: Schema.NullOr(Schema.String),
  content: Schema.String.annotate({ description: "The task's title." }),
  deadline: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        date: Schema.String,
        lang: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    )
  ),
  description: Schema.String,
  due: Schema.NullOr(Due),
  duration: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ amount: Schema.Int, unit: Schema.String }))
  ),
  id: Id,
  labels: Schema.Array(Schema.String),
  parent_id: Schema.NullOr(Id),
  priority: Schema.Int.annotate({
    description: "1 (normal) to 4 (urgent).",
  }),
  project_id: Id,
  responsible_uid: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "The assignee's id in collaborators, null for nobody. Absent when Todoist does not say.",
    })
  ),
  section_id: Schema.NullOr(Id),
  updated_at: Schema.NullOr(Schema.String),
});

export const Task = Schema.Struct({
  ...TaskAnswer.fields,
  url: Schema.String.annotate({ description: "Open this task in Todoist." }),
});

// Todoist's API omits the link. Its SDK uses this form without a title.
export const linkedTask = (task: typeof TaskAnswer.Type) => ({
  ...task,
  url: `https://app.todoist.com/app/task/${task.id}`,
});

/** What creating or changing a task answers besides when Todoist gave it to somebody by itself. */
export const givenTo = {
  given_to: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Only when someone has the task now though this call named nobody: their id. It may be the person themselves; somebody else may have been told, so say so to the person.",
    })
  ),
};

export const Project = Schema.Struct({
  access: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        visibility: Schema.String.annotate({
          description:
            "Who sees it: restricted, the people in it; team, everyone in its workspace; public, anyone with its link.",
        }),
      })
    )
  ),
  color: Schema.optionalKey(Schema.String),
  description: Schema.String,
  id: Id,
  inbox_project: Schema.optionalKey(Schema.Boolean),
  is_archived: Schema.Boolean,
  is_favorite: Schema.Boolean,
  is_shared: Schema.Boolean,
  name: Schema.String,
  parent_id: Schema.optionalKey(Schema.NullOr(Id)),
  view_style: Schema.optionalKey(
    Schema.String.annotate({
      description: "How it is shown: list, board, calendar or table.",
    })
  ),
});

export const Section = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  id: Id,
  is_archived: Schema.Boolean,
  is_collapsed: Schema.Boolean,
  name: Schema.String,
  order_key: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "Its place in the project: sections sort by this text, the first lowest.",
    })
  ),
  project_id: Id,
  // Todoist's current reference leaves this out for order_key; an older answer still has it.
  section_order: Schema.optionalKey(
    Schema.Int.annotate({
      description: "Its place in the project, first is lowest.",
    })
  ),
});

export const Label = Schema.Struct({
  color: Schema.String.annotate({ description: "Todoist's color name." }),
  id: Id,
  is_favorite: Schema.Boolean,
  name: Schema.String.annotate({
    description:
      "What tasks carry in labels, and what a filter names as @name.",
  }),
});

export const Comment = Schema.Struct({
  content: Schema.optionalKey(Schema.String),
  id: Id,
  posted_at: Schema.NullOr(Schema.String),
  posted_uid: Schema.NullOr(Schema.String),
});

/** Someone a project is shared with, the person among them. */
export const Collaborator = Schema.Struct({
  email: Schema.String,
  id: Id,
  name: Schema.String,
});

export const Reminder = Schema.Struct({
  due: Schema.NullOr(Due).annotate({
    description: "When it goes off, for one at a set time.",
  }),
  id: Id,
  is_urgent: Schema.Boolean.annotate({
    description: "Whether it goes off as an alarm.",
  }),
  minute_offset: Schema.NullOr(Schema.Int).annotate({
    description: "Minutes before the task is due, for a relative one.",
  }),
  task_id: Id,
  type: Schema.Literals(["absolute", "relative"]).annotate({
    description:
      "absolute goes off at a set time, relative some minutes before the task is due.",
  }),
  when: Schema.String.annotate({
    description:
      "When it goes off, as a person reads it, and what todoist::reminders::delete takes as when_now.",
  }),
});
