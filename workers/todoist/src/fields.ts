// The fields and failures the worker's contracts share, whichever file they are in.
import { Id } from "connect/service";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { todoist } from "./service.ts";

/** What any Todoist function can fail with. The first two say what a person has to do. */
export const { Failure, account } = todoist;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const cursor = optional(
  Schema.String,
  "next_cursor of the previous page, to read the page after it."
);

export const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most items to return, 50 unless given."
);

export const ById = Schema.Struct({ account, id: Id });

/** What a function answers when Todoist answers with nothing: the id it acted on. */
export const Done = Schema.Struct({ id: Id });

/** Why a thing is not the one the call names, each in words that hold nothing of the person's. */
const WHY = {
  not_there:
    "is not among the ones the account has. List them again; it may be deleted already",
  reads_otherwise:
    "is called otherwise than this call says. Read it again and ask with the words it has now",
  not_among_collaborators:
    "is not one of the people the project is shared with, or is called otherwise than this call says. Read todoist::collaborators::list again",
  sub_projects_differ:
    "has other sub-projects than this call names. Read the projects again, archived ones too, and name every one below it",
  sub_tasks_differ:
    "has another number of open tasks below it than this call says. Read them again",
} as const;

/**
 * The call names something other than what its id points to, so what the person reads when
 * approving it is not what would be changed. Nothing was changed. It never says the words
 * themselves: they are the person's, a failure ends up in traces, and the caller has them.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    id: Schema.String,
    reason: Schema.Literals([
      "not_among_collaborators",
      "not_there",
      "reads_otherwise",
      "sub_projects_differ",
      "sub_tasks_differ",
    ]).annotate({
      description:
        "reads_otherwise: its name or words are not the ones given. not_there: the account has none with this id. sub_projects_differ, sub_tasks_differ: other projects, or another number of tasks, are below it. not_among_collaborators: the project is not shared with the one named.",
    }),
    what: Schema.Literals([
      "comment",
      "filter",
      "label",
      "person",
      "project",
      "reminder",
      "section",
      "task",
    ]),
  }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${this.id} ${WHY[this.reason]}.`;
  }
}

/** What a deletion of the person's own thing can fail with: it reaches nobody else, so it asks no one itself. */
export const OwnFailure = Schema.Union([Failure, NotWhatWasApproved]);

/** What a function that others may see the effect of can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** The name of the thing an id points to, which the person reads when approving. */
export const nameNow = (what: string) =>
  Schema.NonEmptyString.annotate({
    description: `The ${what}'s name as it is now. The person reads it when approving, and nothing changes when the id names another.`,
  });

export const Color = Schema.Literals([
  "berry_red",
  "red",
  "orange",
  "yellow",
  "olive_green",
  "lime_green",
  "green",
  "mint_green",
  "teal",
  "sky_blue",
  "light_blue",
  "blue",
  "grape",
  "violet",
  "lavender",
  "magenta",
  "salmon",
  "charcoal",
  "grey",
  "taupe",
]);

/** At least one of the fields a change names, or there is nothing to change. */
export const changesSomething = <A extends object>(
  ...names: readonly (keyof A & string)[]
) =>
  Schema.makeFilter((input: A) =>
    names.some((name) => input[name] !== undefined)
      ? true
      : `give at least one of ${names.join(", ")}`
  );
