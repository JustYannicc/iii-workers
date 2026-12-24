// The pieces of the line a person approves. The gate shows 256 characters of it, so its author says
// of every value what may happen to it: `cut` or `cutSized` for words that may be shortened where it
// can be seen (a title, a note's text), `exact` for what two of may differ only in what would be left
// out (an address, a file's name, a person, an account). `line` takes no plain text among its
// values, so none gets in without that choice.
import * as Predicate from "effect/Predicate";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * Characters nobody sees, that turn the direction of what follows them, or that end its line. The
 * two that emoji are made of stand where they make one: the variation selector directly after an
 * emoji, the joiner between two.
 */
const UNSEEN =
  /(?![\uFE0F\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}])\uFE0F|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

/** A character by its number: `\u202e`, or `\u{e0041}` for one JSON would write as two. */
const numbered = (character: string) => {
  const code = (character.codePointAt(0) ?? 0).toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};

/** What the gate shows of a line. */
export const SHOWN = 256;

/** A whole text in quotes, with what could pass for the end of it escaped. */
const whole = (words: string) =>
  JSON.stringify(words).replaceAll(UNSEEN, numbered);

/**
 * The start of a text in quotes, at most `most` characters as shown, cut between characters and never
 * inside the host of a link.
 */
export const started = (words: string, most: number) => {
  if (words.length <= most && whole(words).length <= most) {
    return whole(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (whole(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  // A link is cut after its host or before it: the start of a host can read as another one.
  if (/^[^\s/?#]/u.test(words.slice(start.length))) {
    start = start.replace(/https?:\/\/[^\s/?#]*$/iu, "");
  }
  return whole(`${start}…`);
};

const SAYS: unique symbol = Symbol("a piece of the line a person approves");

/**
 * How much room a line has: how long each text that may be cut is, whether the id is in it, and
 * whether every name has to stand whole (`all`), because the call has another line for when they do not fit.
 */
export interface Room {
  readonly all?: boolean;
  readonly id: boolean;
  readonly most: number;
}

/** A piece of a line, which only this module makes: it says itself in the room there is. */
export interface Said {
  readonly [SAYS]: (room: Room) => string;
}

const said = (says: (room: Room) => string): Said => ({ [SAYS]: says });

/** Words as they are, for this module's own: a caller's would pass for the line's. */
export const verbatim = (words: string): Said => said(() => words);

/** What a piece says in the room there is. */
export const saysIn = (piece: Said, room: Room) => piece[SAYS](room);

/** Words that may be shortened, in quotes: a name the person knows by its start. */
export const cut = (words: string): Said =>
  said(({ most }) => started(words, most));

const thousands = new Intl.NumberFormat("en");

/** The same, with how long all of it is when it was cut: `"See you at lu…" (1,204 characters)`. */
export const cutSized = (words: string): Said =>
  said(({ most }) => {
    const shown = started(words, most);
    return words.length <= most && shown === whole(words)
      ? shown
      : `${shown} (${thousands.format(words.match(/./gsu)?.length ?? 0)} characters)`;
  });

/** What is never shortened, in quotes: an address, a file's name, a person, an account, a tag. */
export const exact = (words: string): Said =>
  // One longer than the whole line has no room anywhere: it is not read to its end.
  verbatim(whole(words.length > SHOWN ? words.slice(0, SHOWN) : words));

/**
 * A type that is some literals, never any text or a template with one in it: what the worker's
 * author wrote, no caller's words.
 */
export type Literal<S extends string> = S extends unknown
  ? Partial<Record<S, undefined>> extends Record<S, undefined>
    ? never
    : S
  : never;

/** Words of the worker's own, without quotes: only what is a literal in its source. */
export const own = <const S extends string>(words: S & Literal<S>): Said =>
  verbatim(words);

/** A line, or a part of one: `` line`Delete ${cut(title)} for good` ``. */
export const line = (
  words: TemplateStringsArray,
  ...values: readonly (Said | number)[]
): Said =>
  said((room) =>
    words
      .map((text, at) => {
        const value = values[at];
        if (value === undefined) {
          return text;
        }
        return `${text}${Predicate.isNumber(value) ? value : value[SAYS](room)}`;
      })
      .join("")
  );

/** Nothing, where a part is left out. */
export const nothing = line``;

/** The pieces one after the other, with commas between them; `none` when there are none. */
export const joined = (pieces: readonly Said[]): Said =>
  said((room) => {
    let all = "";
    for (const [at, piece] of pieces.entries()) {
      all += `${at === 0 ? "" : ", "}${piece[SAYS](room)}`;
      // It has no room any more, however many follow.
      if (all.length > SHOWN) {
        break;
      }
    }
    return pieces.length === 0 ? "none" : all;
  });

/** Every name, none left out or shortened. */
export const exactList = (names: readonly string[]): Said =>
  joined(names.map(exact));

/**
 * As many of the names as fit in three times `most`, at least one, and how many more there are. In
 * the full line of `elseTotals` it is `exactList`: where that does not fit, the totals say so.
 */
export const cutList = (names: readonly string[]): Said => {
  // Written once, however many lengths a line is tried in.
  let every: Said | undefined;
  return said((room) => {
    const { all = false, most } = room;
    if (all || names.length === 0) {
      every ??= exactList(names);
      return every[SAYS](room);
    }
    const shown: string[] = [];
    let length = 0;
    for (const name of names) {
      const next = started(name, most);
      length += next.length + 2;
      if (shown.length > 0 && length > 3 * most) {
        break;
      }
      shown.push(next);
    }
    const more = names.length - shown.length;
    return `${shown.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
  });
};

/** A word whose plural is no plain `s` (entry, box, address), or may not be (day): it is given. */
export type AddsS<S extends string> =
  S extends `${string}${"ch" | "s" | "sh" | "x" | "y" | "z"}` ? never : S;

interface Count {
  <const S extends string>(many: number, one: AddsS<S> & Literal<S> & S): Said;
  <const S extends string, const P extends string>(
    many: number,
    one: Literal<S> & S,
    others: Literal<P> & P
  ): Said;
}

/** How many of something: `1 note`, `3 notes`, `count(3, "entry", "entries")`. */
export const count: Count = (many: number, one: string, others = `${one}s`) =>
  verbatim(`${many} ${many === 1 ? one : others}`);

const ISO =
  /^(?<year>\d{4})-(?<month>\d\d)-(?<day>\d\d)T(?<hour>\d\d):(?<minute>\d\d)(?::(?<second>[0-5]\d)(?:\.(?<part>\d+))?)?(?:Z|(?<sign>[+-])(?<ahead>[01]\d|2[0-3]):(?<past>[0-5]\d))$/u;

const MINUTE_MS = 60_000;

/** The minutes a zone is ahead of UTC, from what stands behind the time. */
const aheadOf = (sign = "+", hours = "0", minutes = "0") =>
  (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));

/** That moment in UTC, or undefined for a text that does not say one, or says one there is not. */
const inUtc = (instant: string): string | undefined => {
  const at = ISO.exec(instant)?.groups;
  if (at === undefined) {
    return undefined;
  }
  // As if in UTC: a day or an hour there is not comes back as another.
  const given = instant.slice(0, "2026-12-31T10:15".length);
  const local = Date.parse(`${given}:00Z`);
  if (
    Number.isNaN(local) ||
    !new Date(local).toISOString().startsWith(`${given}:`)
  ) {
    return undefined;
  }
  const utc = new Date(
    local - aheadOf(at.sign, at.ahead, at.past) * MINUTE_MS
  ).toISOString();
  // Before the year 0 and after 9999 it is written otherwise.
  if (!/^\d{4}-/u.test(utc)) {
    return undefined;
  }
  const part = (at.part ?? "").replace(/0+$/u, "");
  const second = `${at.second ?? "00"}${part === "" ? "" : `.${part}`}`;
  return `${utc.slice(0, given.length).replace("T", " ")}${second === "00" ? "" : `:${second}`} UTC`;
};

/**
 * A moment in UTC, whichever zone it is given in: `2026-12-11 20:15 UTC`, with its seconds when
 * they are not zero. A text without a zone, or of a day there is not, says no moment: it stands as
 * it was given.
 */
export const moment = (instant: string): Said => {
  const utc = inUtc(instant);
  return utc === undefined ? exact(instant) : verbatim(utc);
};

/** How long each text that may be cut is, the longest that fits first. */
export const LENGTHS = [120, 90, 60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whose account a call acts for, and the id it names. */
export interface ActsFor {
  readonly account: string | undefined;
  readonly id?: string | number | undefined;
}

/** An id as services write them; any other is in quotes, or it could pass for the line's words. */
const PLAIN_ID = /^[\w-]+$/u;

/**
 * The line a person approves: what the call does, then, for one that acts for a connected account,
 * whose, and the id it names. The id says nothing to a person and is in the call, so it is left out
 * before a text is shortened.
 */
export const approvalLine = (what: Said, actsFor?: ActsFor): Said => {
  if (actsFor === undefined) {
    return what;
  }
  const { account, id } = actsFor;
  const whose =
    account === undefined ? "default account" : `account ${whole(account)}`;
  const named = String(id ?? "");
  const which = PLAIN_ID.test(named) ? named : whole(named);
  return said(
    (room) =>
      `${what[SAYS](room)}. As ${whose}${room.id && id !== undefined ? ` (${which})` : ""}`
  );
};

/** A line in the most room there is; undefined when it does not fit, or, with `all`, leaves names out or cuts them. */
export const fitting = (says: Said, all: boolean): string | undefined => {
  for (const most of LENGTHS) {
    for (const id of [true, false]) {
      const text = says[SAYS]({ all, id, most });
      if (text.length <= SHOWN) {
        return text;
      }
    }
  }
  return undefined;
};

/** What the person reads of a line, or undefined when it cannot show them all of it. */
export const shown = (says: Said): string | undefined => fitting(says, false);
