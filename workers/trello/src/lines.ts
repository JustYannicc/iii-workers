// The lines that name people, whole, as the person approving reads them. The contracts hold a call
// to them, and to the name of a board that others lose: one the gate would cut off is refused. The person may be asked about it
// before that, so its line says that it will be.
import { Schema } from "effect";

import { mentionsIn } from "./mentions.ts";
import { SEERS, seenBy } from "./visibility.ts";
import type { Audience, Seen } from "./visibility.ts";
import { addressSaid, fitted, isShown, quoted, whole } from "./words.ts";

/** Refuses a call whose line would not show everyone it names, or what else it never cuts. */
export const showsWhole = <I>(
  lineOf: (input: I) => string,
  why = "the person could not read everyone this names in the 256 characters they are shown: name fewer at once, or let them do it in Trello"
) => Schema.makeFilter((input: I) => (isShown(lineOf(input)) ? true : why));

/** The line for the person, or that a call will be refused since they could not read whom it names. */
export const orRefused =
  <I>(
    lineOf: (input: I) => string,
    why = "Too many people, or too long a name,"
  ) =>
  (input: I) => {
    const line = lineOf(input);
    return isShown(line) ? line : `${why} to show: this will be refused`;
  };

interface OnBoard {
  readonly account?: string | undefined;
  readonly board_id: string;
  readonly board_name: string;
}
/** Archiving a board others see; its name whole, since two may differ only at their end. */
export const archiveLine = ({
  account,
  board_id,
  board_name,
  visibility_now,
}: OnBoard & { readonly visibility_now: Seen }) =>
  fitted(
    () =>
      `Archive the Trello board ${whole(board_name)}: it goes away for ${SEERS[visibility_now]}. Nothing is deleted, and bringing it back asks you again`,
    account,
    board_id
  );

interface OnCard {
  readonly account?: string | undefined;
  readonly board_name: string;
  readonly card_id: string;
  readonly card_name: string;
}

/** Which card a call acts on, as the person reads it: its title and its board. */
export const cardOf = (
  { board_name, card_name }: Pick<OnCard, "board_name" | "card_name">,
  most: number
) =>
  `the Trello card ${quoted(card_name, most)} of the board ${quoted(board_name, most)}`;

/** What a call changes, as the person reads it, only what was given: `rename it to "Home"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

const people = (usernames: readonly string[]) =>
  usernames.map(whole).join(", ");

const AS = {
  admin: "an ADMIN, who can change everything",
  normal: "a normal member",
  observer: "an observer",
} as const;

export const inviteLine = ({
  account,
  board_id,
  board_name,
  email,
  role = "normal",
  username = "",
}: OnBoard & {
  readonly email?: string | undefined;
  readonly role?: keyof typeof AS | undefined;
  readonly username?: string | undefined;
}) =>
  fitted(
    (most) => {
      const [who, unsure] =
        email === undefined
          ? [`the Trello member ${whole(username)}`, ""]
          : [
              addressSaid(email, most),
              "; if on it, their role changes; a guest may cost money",
            ];
      return `Invite ${who} to the Trello board ${quoted(board_name, most)} as ${AS[role]}. They are told and see it all${unsure}`;
    },
    account,
    board_id
  );

export const removeMemberLine = ({
  account,
  board_id,
  board_name,
  username,
}: OnBoard & { readonly username: string }) =>
  fitted(
    (most) =>
      `Take the Trello member ${whole(username)} off the Trello board ${quoted(board_name, most)}: a private board closes to them, with all its cards`,
    account,
    board_id
  );

export const setMembersLine = ({
  account,
  taken_off,
  usernames,
  ...card
}: OnCard & {
  readonly taken_off: readonly string[];
  readonly usernames: readonly string[];
}) =>
  fitted(
    (most) => {
      const off =
        taken_off.length === 0 ? "" : `Take off ${people(taken_off)}. `;
      const on = usernames.length === 0 ? "nobody" : people(usernames);
      return `${off}Then on ${cardOf(card, most)}: ${on}. Those put on or taken off are told`;
    },
    account,
    card.card_id
  );

/** Whom Trello tells of a changed checklist item. */
const toldOf = (
  mentioned: readonly string[],
  named: readonly (string | null | undefined)[]
) => {
  if (mentioned.length > 0) {
    return `${mentioned.join(", ")} and whoever has it are told`;
  }
  return named.some((one) => (one ?? null) !== null)
    ? "They are told"
    : "Whoever it is assigned to is told";
};

/** Whom an item is taken from and given to. */
const handed = (from: string | undefined, to: string | undefined) => {
  if (from === undefined) {
    return to === undefined ? undefined : `give it to ${whole(to)}`;
  }
  return to === undefined
    ? `take it from ${whole(from)}`
    : `take it from ${whole(from)} for ${whole(to)}`;
};

export const checkItemLine = ({
  account,
  due,
  id,
  name,
  name_now,
  username,
  username_now,
  ...card
}: OnCard & {
  readonly due?: string | null | undefined;
  readonly id: string;
  readonly name?: string | undefined;
  readonly name_now: string;
  readonly username?: string | null | undefined;
  readonly username_now?: string | null | undefined;
}) =>
  fitted(
    (most) =>
      `Trello check item ${quoted(name_now, most)}, card ${quoted(card.card_name, most)}, board ${quoted(card.board_name, most)}: ${listing(
        handed(username_now ?? undefined, username ?? undefined),
        name !== undefined && `reword it to ${quoted(name, most)}`,
        due !== undefined && (due === null ? "no date" : `due ${whole(due)}`)
      )}. ${toldOf(mentionsIn(name ?? ""), [username, username_now])}`,
    account,
    id
  );

/** How much of a comment tells the person which one it is, in characters. */
export const ENOUGH = 200;

interface Said {
  readonly author: string | null;
  readonly more_characters?: number | undefined;
  readonly starts_with: string;
}

/** A comment as the person reads it: whose it is and how it begins. */
export const commentOf = (
  { author, more_characters = 0, starts_with }: Said,
  most: number
) => {
  const whose =
    author === null
      ? "by someone no longer on Trello"
      : `by ${quoted(author, most)}`;
  const long =
    more_characters === 0
      ? ""
      : ` (${ENOUGH + more_characters} characters long)`;
  return `the comment ${whose}, ${quoted(starts_with, most)}${long},`;
};

export const rewordCommentLine = ({
  account,
  id,
  text,
  ...comment
}: OnCard & Said & { readonly id: string; readonly text: string }) =>
  fitted(
    (most) => {
      const told = mentionsIn(text);
      return `Change ${commentOf(comment, most)} to say ${quoted(text, most)}, for everyone who sees ${cardOf(comment, most)}${told.length === 0 ? "" : `. ${told.join(", ")} may be told`}`;
    },
    account,
    id
  );

/** Whom Trello tells of a new comment. */
const toldOfComment = (mentioned: readonly string[]) =>
  mentioned.length === 0
    ? "Those who follow the card are told"
    : `${mentioned.join(", ")} and those who follow the card are told`;

export const commentLine = ({
  account,
  text,
  ...card
}: Audience & OnCard & { readonly text: string }) =>
  fitted(
    (most) =>
      `Comment ${quoted(text, most)} on ${cardOf(card, most)}: ${SEERS[seenBy(card)]} can read it. ${toldOfComment(mentionsIn(text))}`,
    account,
    card.card_id
  );
