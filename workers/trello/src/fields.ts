// The fields and failures the worker's contracts share, whichever file they are in.
import { Id } from "connect/service";
import { Schema } from "effect";

import { service } from "./service.ts";

/** What any Trello function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** What a function answers when Trello answers with nothing worth keeping: the id it acted on. */
export const Done = Schema.Struct({ id: Id });

/** The name of the thing an id points to, which the person reads when approving. */
export const nameNow = (what: string) =>
  Schema.String.annotate({
    description: `The ${what}'s name as it is now. The person reads it when approving, and nothing changes when the id names another.`,
  });

/** The card a call acts on: its id or short link, its title now and its board's name now. */
export const onCard = {
  account,
  board_name: nameNow("card's board"),
  card_id: Id.annotate({ description: "The card, by id or short link." }),
  card_name: nameNow("card"),
};

/**
 * A due date, or none. A day alone, or a time without its zone, is refused: Trello keeps a moment,
 * and its reference does not say which one it would make of those.
 */
export const due = optional(
  Schema.NullOr(
    Schema.String.check(
      Schema.isPattern(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u
      )
    )
  ),
  "When it is due, as an ISO 8601 time with its zone, such as 2026-12-24T17:00:00Z or 2026-12-24T18:00:00+01:00; null clears it."
);

/** The board a call acts on: its id or short link, and its name now. */
export const onBoard = {
  account,
  board_id: Id.annotate({ description: "The board, by id or short link." }),
  board_name: nameNow("board"),
};

/** Who sees the board something goes to: neither means its members alone. */
export const seenBy = {
  to_public_board: Schema.Boolean.annotate({
    description:
      "Whether the board it goes to is public (prefs.permissionLevel public in trello::boards::list), so that anyone on the internet then sees it. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
  to_workspace_board: Schema.Boolean.annotate({
    description:
      "Whether the whole Workspace of the board it goes to sees that board (prefs.permissionLevel org), not only its members. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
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
export const ASKS = "It runs only after the person approves exactly this call.";

/** What one that needs a right connect did not ask for from the start says of it. */
export const LATER_RIGHT =
  "An account connected before this right was asked for has to sign in again: SignInRequired carries the link.";

/** What an update that replaces something hands back; `fields` are those it may replace. */
export const handsBack = <F extends Schema.Struct.Fields>(fields: F) => ({
  before: optional(
    Schema.Struct(fields),
    "What this call replaced, as it was just before: give it back to undo it."
  ),
  not_as_asked: optional(
    Schema.Array(Schema.String),
    "Only beside before, and only when Trello took the change and its answer shows these otherwise than asked, or not at all: look at the thing before trying again."
  ),
});

/** What an update says of it. */
export const HANDS_BACK =
  "What it replaces comes back as before; read it first when it matters, since an answer that is lost loses it too.";
