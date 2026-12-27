// The lines that name people, whole, as the person approving reads them. The contracts hold a call
// to them, to the name of a board that others lose and to where a link leads: one the gate would cut
// off is refused. The person may be asked about it before that, so its line says that it will be.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { mentionsIn } from "./mentions.ts";
import { seenAs, SEERS, seenBy } from "./visibility.ts";
import type { Audience, Seen } from "./visibility.ts";
import {
  addressSaid,
  fitted,
  isShown,
  linkSaid,
  quoted,
  whole,
} from "./words.ts";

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
/**
 * Archiving a board others see; its name whole, since two may differ only at their end. A closed
 * board is hidden and cannot be edited, and Trello tells its other members (`closing-a-board`).
 */
export const archiveLine = ({
  account,
  board_id,
  board_name,
  visibility_now,
}: OnBoard & { readonly visibility_now: Seen }) =>
  fitted(
    () =>
      `Archive the Trello board ${whole(board_name)} for ${SEERS[visibility_now]}: hidden, nobody can change it, and its members are told. Nothing is deleted`,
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

/**
 * Attaching a link, where it leads always whole to its host. Trello tells whoever watches the card, its
 * list or its board (`receiving-trello-notifications`).
 */
export const attachLine = ({
  account,
  name,
  url,
  ...card
}: Audience &
  OnCard & { readonly name?: string | undefined; readonly url: string }) =>
  fitted(
    (most) =>
      `Attach the link ${linkSaid(url, most)}${name === undefined ? "" : `, called ${quoted(name, most)},`} to ${cardOf(card, most)}: ${seenAs(seenBy(card), "it")}, all watchers are told`,
    account,
    card.card_id
  );

/** What a call changes, as the person reads it, only what was given: `rename it to "Home"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

const people = (usernames: readonly string[]) =>
  usernames.map(whole).join(", ");

// What each may do: `changing-permissions-on-a-board` and `adding-observers-to-boards`. Members add
// and remove others unless the board leaves that to its admins.
const AS = {
  admin: "an ADMIN, who can do anything on it",
  normal: "a member, who may change cards and members",
  observer: "an observer, who looks and may comment",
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
      // By username Trello adds nobody who would cost money (allowBillableGuest is false unless given);
      // by email its reference says nothing of it.
      return `Invite ${who} to Trello board ${quoted(board_name, most)} as ${AS[role]}. They are told and see it all${unsure}`;
    },
    account,
    board_id
  );

/** Trello takes them off every card there, and their automations go: `removing-a-member-from-a-board`. */
export const removeMemberLine = ({
  account,
  board_id,
  board_name,
  username,
}: OnBoard & { readonly username: string }) =>
  fitted(
    (most) =>
      `Take the Trello member ${whole(username)} off the Trello board ${quoted(board_name, most)} and all its cards, with their automations there: a private board closes to them, unless an admin of its paid Workspace`,
    account,
    board_id
  );

/**
 * Whom Trello tells of who is on a card: always whoever is added. Of being taken off its help only
 * names an email that can be switched off (`receiving-trello-notifications`).
 */
const toldOfMembers = (taken_off: number, on: number) => {
  if (on === 0) {
    return "Whoever comes off may be told";
  }
  return taken_off === 0
    ? "Whoever is new on it is told"
    : "Whoever is new on it is told, whoever comes off may be";
};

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
      return `${off}Then on ${cardOf(card, most)}: ${on}. ${toldOfMembers(taken_off.length, usernames.length)}`;
    },
    account,
    card.card_id
  );

/** Everyone a text mentions, as the person reads it: `@card` and `@board` are many. */
const mentioned = (words: string) =>
  mentionsIn(words).map((one) => {
    const everyone = /^@(?<of>board|card)$/iu.exec(one)?.groups?.of;
    return everyone === undefined
      ? one
      : `everyone on the ${everyone.toLowerCase()}`;
  });

/** `@ada`, `@ada and whoever has it`, `@ada, @ben and whoever has it`. */
const andLast = (all: readonly string[]) =>
  all.length < 2
    ? all.join("")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;

const isOrAre = (all: readonly string[]) => (all.length === 1 ? "is" : "are");

/**
 * Whom Trello tells of a changed checklist item: whom it mentions, whoever it is given to, and who has
 * it of a date that is added or changed (`receiving-trello-notifications`). It says nothing of a date
 * that goes, nor of whom an item is taken from, nor of new words that mention nobody.
 */
const toldOf = ({
  due,
  name = "",
  username,
  username_now,
}: {
  readonly due?: string | null | undefined;
  readonly name?: string | undefined;
  readonly username?: string | null | undefined;
  readonly username_now?: string | null | undefined;
}) => {
  const isGiven = (username ?? undefined) !== undefined;
  const isKept = username === undefined && due !== undefined;
  const told = [
    ...mentioned(name),
    ...(isGiven ? ["whoever gets it"] : []),
    ...(isKept && due !== null ? ["whoever has it"] : []),
  ];
  const maybe = [
    ...((username_now ?? undefined) === undefined ? [] : ["whoever had it"]),
    ...(isKept && due === null ? ["whoever has it"] : []),
  ];
  const all = [
    told.length === 0 ? "" : `${andLast(told)} ${isOrAre(told)} told`,
    maybe.length === 0 ? "" : `${andLast(maybe)} may be told`,
  ]
    .filter((one) => one !== "")
    .join(", ");
  return `${all.charAt(0).toUpperCase()}${all.slice(1)}`;
};

/** Whom an item is taken from and given to. */
const handed = (from: string | undefined, to: string | undefined) => {
  if (from === undefined) {
    return to === undefined
      ? "leave it with nobody"
      : `give it to ${whole(to)}`;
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
}) => {
  const told = toldOf({ due, name, username, username_now });
  const isHandedOn = [username, username_now].every(
    (one) => (one ?? undefined) !== undefined
  );
  const lines = [
    told,
    // Fewer words for the same two, where the rest leaves no room.
    ...(isHandedOn && mentionsIn(name ?? "").length === 0
      ? ["Both may be told"]
      : []),
  ].map((who) =>
    fitted(
      (most) =>
        `Trello check item ${quoted(name_now, most)}, card ${quoted(card.card_name, most)}, board ${quoted(card.board_name, most)}: ${listing(
          username !== undefined &&
            handed(username_now ?? undefined, username ?? undefined),
          name !== undefined && `reword it to ${quoted(name, most)}`,
          due !== undefined && (due === null ? "no date" : `due ${whole(due)}`)
        )}${who === "" ? "" : `. ${who}`}`,
      account,
      id
    )
  );
  return lines.find(isShown) ?? lines[0] ?? "";
};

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
  return `the comment ${whose}, ${quoted(starts_with, most, quotedText)}${long},`;
};

export const rewordCommentLine = ({
  account,
  id,
  text,
  ...comment
}: OnCard & Said & { readonly id: string; readonly text: string }) =>
  fitted(
    (most) => {
      const told = mentioned(text);
      return `Change ${commentOf(comment, most)} to say ${quoted(text, most, quotedText)}, for everyone who sees ${cardOf(comment, most)}${told.length === 0 ? "" : `. ${andLast(told)} may be told`}`;
    },
    account,
    id
  );

/**
 * Whom Trello tells of a new comment: whoever watches the card, as its members do unless they stopped,
 * or its list or board (`watching-cards-lists-and-boards`), and whom it mentions. Someone who is not on
 * the board is told only when it is open to the Workspace they are in (`commenting-on-cards`).
 */
const toldOfComment = (text: string, watchers: string) => {
  const named = mentioned(text);
  const only = named.some((one) => one.startsWith("@"))
    ? " (those not on the board maybe not)"
    : "";
  const line = `${andLast([...named, watchers])} are told${only}`;
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
};

export const commentLine = ({
  account,
  text,
  ...card
}: Audience & OnCard & { readonly text: string }) => {
  const lines = ["watchers of the card, list or board", "all watchers"].map(
    (watchers) =>
      fitted(
        (most) =>
          `Comment ${quoted(text, most, quotedText)} on ${cardOf(card, most)}: ${SEERS[seenBy(card)]} can read it. ${toldOfComment(text, watchers)}`,
        account,
        card.card_id
      )
  );
  return lines.find(isShown) ?? lines[0] ?? "";
};
