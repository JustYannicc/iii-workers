// The pieces of the line a person approves. The gate shows 256 characters of it, so its author says
// of every value what may happen to it: `cut` or `cutSized` for a text that may be shortened where it
// can be seen (a message, a note), `cutName` for a title, `exact` for what two of may differ only in what would be left
// out (an address, a file's name, a person, an account). `line` takes no plain text among its
// values, so none gets in without that choice.
import * as Predicate from "effect/Predicate";

import {
  fittingStart,
  linksFollow,
  startOfName,
  startOfText,
} from "./line-cut.ts";
import type { Whole } from "./line-cut.ts";

/**
 * Scripts that are written with the two joiners inside a word: those whose letters join
 * (https://www.unicode.org/Public/UCD/latest/ucd/ArabicShaping.txt) and the Indic ones.
 */
const JOINED_SCRIPTS = [
  "Adlam",
  "Arabic",
  "Bengali",
  "Devanagari",
  "Gujarati",
  "Gurmukhi",
  "Hanifi_Rohingya",
  "Kannada",
  "Malayalam",
  "Mandaic",
  "Mongolian",
  "Nko",
  "Oriya",
  "Sinhala",
  "Syriac",
  "Tamil",
  "Telugu",
] as const;
/** A joiner directly between two letters or marks of one of them. */
const IN_A_WORD = JOINED_SCRIPTS.map((script) => {
  const letter = String.raw`(?=[\p{L}\p{M}])\p{Script_Extensions=${script}}`;
  return `(?<=${letter})[\\u200C\\u200D](?=${letter})`;
}).join("|");

/**
 * In a text (a message, a note, a description) what nobody sees, what turns the direction of what follows
 * it, and what ends its line, U+2800 too, which is drawn as a blank. `stays` is what is ordinary there: the
 * joiners inside a word of Persian or Sinhala, and what an emoji is made of, the variation selector directly
 * after one or in a keycap, the joiner between two. Other blanks stand too: French has a no-break one before
 * `!` and `?`, and one more or less changes nothing it says.
 */
const UNSEEN_IN_TEXTS = new RegExp(
  [
    `(?<stays>(?=[\\u200C\\u200D])(?:${IN_A_WORD})`,
    String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}])\uFE0F`,
    String.raw`(?<=[#*\d])\uFE0F(?=\u20E3)`,
    String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)\u200D(?=\p{Extended_Pictographic}))`,
    String.raw`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]`,
  ].join("|"),
  "gu"
);
/**
 * In a name (whatever two things may differ in: a name, a title, a label, an id, an account, an address, a file)
 * every one of them, those of an emoji too, since many are drawn the same without, and every blank but
 * the plain one.
 */
const UNSEEN_IN_NAMES =
  /(?! )[\p{Cc}\p{Cf}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/gu;

/** A character by its number: `\u202e`, or `\u{e0041}` for one JSON would write as two. */
export const numbered = (character: string) => {
  const code = (character.codePointAt(0) ?? 0).toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};

/** What the gate shows of a line. */
export const SHOWN = 256;

/**
 * Words with all that `UNSEEN_IN_TEXTS` finds by its number: for a whole line too, whose own words have
 * none of it, so that whatever is left in one came from a value.
 */
export const unseenInText = (words: string) =>
  words.replaceAll(
    UNSEEN_IN_TEXTS,
    (found, stays?: string) => stays ?? numbered(found)
  );

/** A text in quotes, whole, with what could pass for the end of it escaped. */
export const quotedText = (words: string) =>
  unseenInText(JSON.stringify(words));

/**
 * What stands in quotes already, such as a value as JSON, with what nobody sees in a name by its number:
 * for a value that may name something.
 */
export const unseenInJson = (json: string) =>
  json.replaceAll(UNSEEN_IN_NAMES, numbered);

/**
 * The flags of England, Scotland and Wales: a black flag, five letters nobody sees and the sign that ends them.
 * Only these three, as Unicode recommends no other. None of them is a number, so `\u{gbeng}` is never read as one.
 */
const FLAG_OF_LETTERS =
  /(?<=\u{1F3F4})\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu;
/** How far such a letter stands behind the plain one. */
const LETTERS_FROM = 0xe_00_00;

/** The letters of such a flag in one, since their six numbers alone take 54 characters: `\u{gbeng}`. */
const inLetters = (found: string) =>
  `\\u{${Array.from(found, (letter) =>
    String.fromCodePoint((letter.codePointAt(0) ?? 0) - LETTERS_FROM)
  )
    .slice(0, -1)
    .join("")}}`;

/**
 * A name in quotes, whole. Two that differ in what nobody sees read differently. One twice as long as the
 * whole line has no room anywhere, since only a flag is shown in less than it takes, 11 characters for 14: it
 * is not read to its end.
 */
export const quotedName = (words: string) =>
  unseenInJson(
    JSON.stringify(words.slice(0, 2 * SHOWN)).replaceAll(
      FLAG_OF_LETTERS,
      inLetters
    )
  );

/**
 * The start of a name that takes more than `most` characters as shown, cut between characters and
 * never inside the host of a link; undefined for one that has room whole.
 */
const startOf = (words: string, most: number) => {
  const start = fittingStart(words, most, quotedName, true);
  if (start === undefined) {
    return;
  }
  // A link is cut after its host or before it: the start of a host can read as another one.
  return /^[^\s/?#]/u.test(words.slice(start.length))
    ? start.replace(/https?:\/\/[^\s/?#]*$/iu, "")
    : start;
};

/** A name in quotes, or its start where it takes more than `most` characters, never cut inside an address. */
export const started = (words: string, most: number) => {
  const start = startOfName(words, most, quotedName);
  return quotedName(start === undefined ? words : `${start}…`);
};

const SAYS: unique symbol = Symbol("a piece of the line a person approves");

/**
 * How much room a line has: how long each text that may be cut is, whether the id is in it, how short
 * its wording is (`words`, in `shorter`), which parts are gone (`gone`, in `mayGo`), whether every
 * name has to stand whole (`all`), because the call has another line for when they do not fit, and how
 * an address is said (`addresses`): with all there is to it, once where the call has its host in another
 * form than its letters, or without the small note behind it too, so that no call is refused for either.
 * `links` is whether a text that is cut says that links follow in the rest of it.
 */
export interface Room {
  readonly addresses?: "all" | "few" | "once";
  readonly all?: boolean;
  readonly gone: 0 | 1 | 2;
  readonly id: boolean;
  readonly links?: boolean;
  readonly most: number;
  readonly words: 0 | 1 | 2;
}

/** A piece of a line, which only this module makes: it says itself in the room there is. */
export interface Said {
  readonly [SAYS]: (room: Room) => string;
}

export const said = (says: (room: Room) => string): Said => ({ [SAYS]: says });

/** Words as they are, for this module's own: a caller's would pass for the line's. */
export const verbatim = (words: string): Said => said(() => words);

/** What a piece says in the room there is. */
export const saysIn = (piece: Said, room: Room) => piece[SAYS](room);

/** A text as it is shown in the room there is, with what is said of links in the rest of it. */
const textIn = (words: string, inQuotes: Whole = quotedText) => {
  // Counted once for each start, however many rooms a line is tried in.
  const known = new Map<number, string | undefined>();
  return ({ links = true, most }: Room) => {
    const start = startOfText(words, most, inQuotes, inQuotes === quotedName);
    if (start === undefined) {
      return { isCut: false, shown: inQuotes(words) };
    }
    const from = start.length;
    if (links && !known.has(from)) {
      known.set(from, linksFollow(words.slice(from)));
    }
    return {
      follow: links ? known.get(from) : undefined,
      isCut: true,
      shown: inQuotes(`${start}…`),
    };
  };
};

const cutAs = (words: string, inQuotes: Whole): Said => {
  const text = textIn(words, inQuotes);
  return said((room) => {
    const { follow, shown } = text(room);
    return follow === undefined ? shown : `${shown} (${follow})`;
  });
};

/**
 * A text that may be shortened, in quotes: a message, a note. It is never cut inside an address, and says
 * when links follow in the rest: `"The notes are at…" (a link follows)`.
 */
export const cut = (words: string): Said => cutAs(words, quotedText);

/** The same for what tells two things apart: a title, or a name that may be shortened. */
export const cutName = (words: string): Said => cutAs(words, quotedName);

const thousands = new Intl.NumberFormat("en");

const sizedAs = (words: string, unit: Said, inQuotes: Whole): Said => {
  const text = textIn(words, inQuotes);
  // Counted once too.
  let length: string | undefined;
  return said((room) => {
    const { follow, isCut, shown } = text(room);
    if (!isCut) {
      return shown;
    }
    length ??= thousands.format(words.match(/./gsu)?.length ?? 0);
    return `${shown} (${length}${unit[SAYS](room)}${follow === undefined ? "" : `, ${follow}`})`;
  });
};

const CHARACTERS = verbatim(" characters");

/**
 * `cut`, with how long all of it is when it was cut: `"See you at lu…" (1,204 characters)`, and that links follow. `unit`
 * is what follows the number: `shorter(own(" characters"), nothing)` leaves it out where room is short.
 */
export const cutSized = (words: string, unit: Said = CHARACTERS): Said =>
  sizedAs(words, unit, quotedText);

/** The same for a title or a name, as `cutName`. */
export const cutNameSized = (words: string, unit: Said = CHARACTERS): Said =>
  sizedAs(words, unit, quotedName);

/** A piece whose line names the links in it by where they lead: no text in it says that links follow. */
export const linksNamed = (piece: Said): Said =>
  said((room) => piece[SAYS]({ ...room, links: false }));

/**
 * What is left of the start of a name when it ends inside a host: what stands before that, without the
 * `@`. A host is what follows an `@` or `://`, and anything else with a dot in it but a part of a path.
 */
const beforeHost = (name: string, start: string) => {
  const goesOn = /^[^\s/?#@]+/u.exec(name.slice(start.length))?.[0];
  if (goesOn === undefined) {
    return start;
  }
  const before = start.replace(/[^\s/?#@]*$/u, "");
  const last = `${start.slice(before.length)}${goesOn}`;
  const isHost =
    /(?:@|:\/\/)$/u.test(before) ||
    (last.includes(".") && !before.endsWith("/"));
  return isHost ? before.replace(/@$/u, "") : start;
};
/**
 * A name, or its start where it is long, for a line that says there is more to read. It is never cut
 * inside a host, bare ones and those of addresses too: undefined when nothing else is left of it.
 */
export const startedName = (name: string, most: number) => {
  const start = startOf(name, most);
  if (start === undefined) {
    return quotedName(name);
  }
  const left = beforeHost(name, start);
  return left === "" ? undefined : quotedName(`${left}…`);
};

/**
 * What is never shortened, in quotes: a file's name, a person, an account, a tag. An address the person
 * judges by is `address`, which says what is odd about it too.
 */
export const exact = (words: string): Said => verbatim(quotedName(words));

/**
 * What can be read as one name and nothing else: letters, digits and the signs of names, addresses and
 * issues, no blank, quote or comma, and none of those signs at its end.
 */
const ONE_NAME = /^[@#]?[A-Za-z0-9](?:[\w./:@+#-]*\w)?$/u;
/** What makes it look like one: `now` alone would read as a word of the line. */
const LIKE_A_NAME = /[./:@+#_-][A-Za-z0-9]/u;
/**
 * What could read as something else all the same: a word in capitals, as a short line has its own
 * (`a.ts-NOTHING-DELETED`), and an address with another host's name before its own.
 */
const MISREAD = /[A-Z]{4}|:\/\/[^/]*@/u;

/** What `bare` says, as words. */
export const bareWords = (words: string) =>
  words.length <= SHOWN &&
  ONE_NAME.test(words) &&
  LIKE_A_NAME.test(words) &&
  !MISREAD.test(words)
    ? words
    : quotedName(words);

/**
 * The same without quotes where it can only be read as a name: `team/engine`, `src/a.ts`, `@ada`, `#4`.
 * Anything else is in quotes, as `exact` has it: `"main"`, `"a.ts, delete b.ts"`.
 */
export const bare = (words: string): Said => verbatim(bareWords(words));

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

/**
 * The same said in fewer words where a line has no room, then in fewer still. Nothing may be left out:
 * the line does not say that anything is missing, and whom a call reaches or what it sets off stands
 * nowhere else. They stand side by side so that each can be read against the first. What the call holds
 * and may go is `mayGo`.
 */
export const shorter = (
  plain: Said,
  short: Said,
  shortest: Said = short
): Said =>
  said((room) => [plain, short, shortest][room.words]?.[SAYS](room) ?? "");

/**
 * A part of a line that goes where there is no room, in the first round, before the words of `shorter`
 * get to their shortest, or only in the second, after that, with what stands in its place then. Everything not marked so stands in every form of the
 * line. Only what the call itself holds may go, since the person finds it there; what a call sets off
 * stands nowhere else. It goes only from a line with totals, which then says that there is more to
 * read: from any other it never does.
 */
export const mayGo = (
  round: 1 | 2,
  piece: Said,
  instead: Said = nothing
): Said => said((room) => (room.gone >= round ? instead : piece)[SAYS](room));

/** Several ways to say the same, of which the shortest is taken. None may leave out what another says. */
export const shortestOf = (first: Said, ...others: readonly Said[]): Said =>
  said((room) => {
    let shortest = first[SAYS](room);
    for (const way of others) {
      const text = way[SAYS](room);
      shortest = text.length < shortest.length ? text : shortest;
    }
    return shortest;
  });

/** The pieces one after the other, with commas or `between` between them; `none` when there are none. */
export const joined = (
  pieces: readonly Said[],
  between: Said = verbatim(", ")
): Said =>
  said((room) => {
    const next = between[SAYS](room);
    let all = "";
    for (const [at, piece] of pieces.entries()) {
      all += `${at === 0 ? "" : next}${piece[SAYS](room)}`;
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
const LENGTHS = [120, 90, 60, 45, 36, 30, 24, 20, 16, 12, 10] as const;
/** The shortest a text gets before the line's own words do. */
const ENOUGH = 20;

/**
 * How a line is made to fit, the first step that does: its texts are cut, its words get fewer, what may
 * go in the first round goes, before the words get to their shortest, then the second round. Then an
 * address takes less: a host in both forms is said once, and then the small note behind it goes. Last goes
 * that links follow in a text that is cut. A line without `shorter`, `mayGo` and `address` is only cut.
 */
export const STEPS = (
  [
    { gone: 0, words: 0 },
    { gone: 0, words: 1 },
    { gone: 1, words: 1 },
    { gone: 0, words: 2 },
    { gone: 1, words: 2 },
    { gone: 2, words: 2 },
    { addresses: "once", gone: 0, words: 2 },
    { addresses: "once", gone: 2, words: 2 },
    { addresses: "few", gone: 0, words: 2 },
    { addresses: "few", gone: 2, words: 2 },
    { addresses: "few", gone: 0, links: false, words: 2 },
    { addresses: "few", gone: 2, links: false, words: 2 },
  ] as const
).map((step) => {
  const lengths = LENGTHS.filter((most) => step.words === 2 || most >= ENOUGH);
  return lengths.map((most) => ({ ...step, most }));
});

/** Whose account a call acts for, and the id it names. */
export interface ActsFor {
  readonly account: string | undefined;
  readonly id?: string | number | undefined;
}

/** An id as services write them; any other is in quotes, or it could pass for the line's words. */
const PLAIN_ID = /^[\w-]+$/u;
/**
 * An id without quotes, or its end, where the line's own words before it say that it is one. One with any
 * other character is in quotes. For a worker that puts its line together itself.
 */
export const idAsShown = (id: string) =>
  PLAIN_ID.test(id) && id.length <= SHOWN ? id : quotedName(id);

/** The same as a piece: `` line`(id …${plainId(end)})` ``. */
export const plainId = (id: string): Said => verbatim(idAsShown(id));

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
    account === undefined
      ? "default account"
      : `account ${quotedName(account)}`;
  const named = String(id ?? "");
  return said(
    (room) =>
      `${what[SAYS](room)}. As ${whose}${room.id && id !== undefined ? ` (${plainId(named)[SAYS](room)})` : ""}`
  );
};

/** The steps in which an address takes less room, the fullest first. */
const ADDRESS_STEPS = ["all", "once", "few"] as const;
type AddressStep = (typeof ADDRESS_STEPS)[number];
const stepOf = (addresses: AddressStep = "all") =>
  ADDRESS_STEPS.indexOf(addresses);

/**
 * A line in the most room there is, or undefined when it does not fit. With `more`, the words that tell
 * the person of the whole call, every name in it stands whole, and what may go can go: the line then
 * ends with them. Without, nothing goes. `furthest` is the last step an address may go to for room.
 */
export const fitting = (
  says: Said,
  more?: string,
  furthest: AddressStep = "few"
): string | undefined => {
  const all = more !== undefined;
  const rooms: readonly Omit<Room, "id">[] = STEPS.flat();
  for (const room of rooms) {
    if ((room.gone > 0 && !all) || stepOf(room.addresses) > stepOf(furthest)) {
      continue;
    }
    for (const id of [true, false]) {
      const text = `${says[SAYS]({ ...room, all, id })}${room.gone > 0 ? `. ${more}` : ""}`;
      if (text.length <= SHOWN) {
        return text;
      }
    }
  }
  return undefined;
};

/**
 * What a piece says with texts of at most `most` characters and its words that short, for a line that a
 * worker still puts together itself. It holds the piece to nothing: no line of this module takes it.
 */
export const inRoom = (
  piece: Said,
  { addresses, most, words }: Pick<Room, "addresses" | "most" | "words">
): string =>
  piece[SAYS]({
    gone: 0,
    id: true,
    most,
    words,
    ...(addresses !== undefined && { addresses }),
  });

/** In what words an address stands while such a worker's lines are tried, in this order. */
const ADDRESSES = ["all", "once", "few"] as const;
/**
 * The one that is tried now. A line is made at once, from start to end, so it is the same for every piece of
 * it, and what stands between the line and an address hands on nothing but the length.
 */
let trying: (typeof ADDRESSES)[number] = "all";

/** What a piece says in texts of at most `most` characters, in a line `firstShown` tries. */
export const atLength = (piece: Said, most: number): string =>
  inRoom(piece, { addresses: trying, most, words: 2 });

/** One way to say a line, and how long each text in it may be, the longest first. */
export interface Try {
  readonly lengths: readonly number[];
  /** The line, or several of it, the fullest first. */
  readonly says: (most: number) => string | readonly string[];
}

/** The line `firstShown` made last, where nothing it tried has room. */
let withoutRoom: string | undefined;

/** Whether `firstShown` just made this line and found no room for it: its worker may not refuse such a call. */
export const hasNoRoom = (words: string) => words === withoutRoom;

/**
 * The first line that the gate shows whole, or the last one tried, for a worker that puts its lines together
 * itself. Every way at each of its lengths comes before an address takes less room, so that no text that
 * could be cut stands where a word about an address had to go: then all of them again with a host in both
 * forms said once, and again without the small note behind an address. So no call is refused for either.
 */
export const firstShown = (tries: readonly Try[]): string => {
  withoutRoom = undefined;
  const before = trying;
  let last = "";
  try {
    for (trying of ADDRESSES) {
      for (const { lengths, says } of tries) {
        for (const most of lengths) {
          for (const whole of [says(most)].flat()) {
            // Before it is measured. One that is too long already only gets longer.
            const text = whole.length <= SHOWN ? unseenInText(whole) : whole;
            if (text.length <= SHOWN) {
              return text;
            }
            last = text;
          }
        }
      }
    }
  } finally {
    trying = before;
  }
  withoutRoom = last;
  return last;
};

/**
 * What the person reads of a line, or undefined when it cannot show them all of it.
 *
 * With `addresses`, only when it can without an address taking less room than that: `"all"` with all
 * that `address` says, `"once"` without a host in both forms, `"few"`, as without it, without the small
 * note too. A worker that has several wordings asks for each with `"all"`, then for each with `"once"`:
 * a note is then never left out where a shorter wording has room for it.
 */
export const shown = (
  says: Said,
  { addresses }: { readonly addresses?: AddressStep } = {}
): string | undefined => fitting(says, undefined, addresses);
