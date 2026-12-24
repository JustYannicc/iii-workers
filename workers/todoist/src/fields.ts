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
  open_tasks_differ:
    "has another number of open tasks in it than this call says. Read them again",
  reads_otherwise:
    "is called otherwise than this call says. Read it again and ask with the words it has now",
  not_among_collaborators:
    "is not one of the people the project is shared with, or has another name or email than this call says. Read todoist::collaborators::list again",
  seen_by_others:
    "is seen by others than this call says. Read its access again with todoist::projects::get",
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
      "open_tasks_differ",
      "reads_otherwise",
      "seen_by_others",
      "sub_projects_differ",
      "sub_tasks_differ",
    ]).annotate({
      description:
        "reads_otherwise: its name or words are not the ones given. not_there: the account has none with this id. sub_projects_differ, sub_tasks_differ: other projects, or another number of tasks, are below it. open_tasks_differ: another number of open tasks is in the section. seen_by_others: the project has another visibility. not_among_collaborators: the project is not shared with the one named.",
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

/** What a change of the person's own thing can fail with: it can be taken back, so it asks no one. */
export const OwnFailure = Schema.Union([Failure, NotWhatWasApproved]);

/** What a function that asks the person first can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** Who sees a project, as the person reads it; `when` says of which moment. */
export const visibilityNow = (when: string) =>
  Schema.Literals(["restricted", "team", "public", "unknown"]).annotate({
    description: `Who sees it ${when}: access.visibility of todoist::projects::get, or unknown when Todoist gives none. The person reads it when approving, and nothing changes when it is another.`,
  });

/** What an update replaced; `fields` are those it may. */
export const replaced = <F extends Schema.Struct.Fields>(fields: F) =>
  optional(
    Schema.Struct(fields),
    "What this call replaced of the fields named here, as it was just before; a text is empty where there was none. Give it back to undo the change."
  );

/** What an update says of what it replaces. */
export const HANDS_BACK =
  "What it replaces comes back as before, for the fields that has; read it first when that matters, since an answer that is lost loses it too.";

/**
 * How an old date is given back. "tomorrow" means another day by then, so one that does not repeat
 * goes back as its day. A day alone would end the repeating, and the words alone start it anew.
 * https://developer.todoist.com/api/v1/#tag/Due-dates
 */
export const DUE_BACK =
  "Give the date of one that does not repeat back as due_date. For one that repeats, give its string back as due_string with the day it was due, such as every friday starting 25 Dec 2026. Look at the due in that answer: words in another language than English, or a day that has passed, can come out otherwise.";

/** What Todoist leaves open of notes: its reference takes an empty text and does not say what it does. */
export const EMPTY_UNSAID =
  "Todoist's reference does not say that an empty text clears them: the answer's description shows whether it did.";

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
