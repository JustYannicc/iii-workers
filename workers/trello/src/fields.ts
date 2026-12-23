// The fields and failures the worker's contracts share, whichever file they are in.
import { Id } from "connect/service";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";

/** What any Trello function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** What a function answers when Trello answers with nothing worth keeping: the id it acted on. */
export const Done = Schema.Struct({ id: Id });

/**
 * A call the person approved names something other than what its id points to: it is called
 * otherwise than the person was shown. Nothing was changed.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    approved: Schema.String.annotate({
      description: "The words the person read when approving.",
    }),
    id: Schema.String,
    what: Schema.Literals([
      "attachment",
      "board",
      "card",
      "checklist",
      "checklist item",
      "comment",
      "label",
      "list",
      "workspace",
    ]),
  }
) {
  override get message() {
    return `The ${this.what} ${this.id} does not read ${JSON.stringify(this.approved)}, which the person approved: nothing was changed. Read it again and ask with the words it has now.`;
  }
}

/** What a function that others may see the effect of can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** The name of the thing an id points to, which the person reads when approving. */
export const nameNow = (what: string) =>
  Schema.String.annotate({
    description: `The ${what}'s name as it is now. The person reads it when approving, and nothing changes when the id names another.`,
  });

/** The card a call acts on: its id or short link, and its title now. */
export const onCard = {
  account,
  card_id: Id.annotate({ description: "The card, by id or short link." }),
  card_name: nameNow("card"),
};

/** The board a call acts on: its id or short link, and its name now. */
export const onBoard = {
  account,
  board_id: Id.annotate({ description: "The board, by id or short link." }),
  board_name: nameNow("board"),
};

export const position = optional(
  Schema.Literals(["top", "bottom"]),
  "Where it goes: top is first, bottom last."
);

/** At least one of the fields a change names, or there is nothing to change. */
export const changesSomething = <A extends object>(
  ...names: readonly (keyof A & string)[]
) =>
  Schema.makeFilter((input: A) =>
    names.some((name) => input[name] !== undefined)
      ? true
      : `give at least one of ${names.join(", ")}`
  );

/** What every function that waits for the person says of it. */
export const ASKS =
  "Others on the board see it, so it runs only after the person approves exactly this call.";

/** What one that needs a right connect did not ask for from the start says of it. */
export const LATER_RIGHT =
  "An account connected before this right was asked for may have to sign in again.";
