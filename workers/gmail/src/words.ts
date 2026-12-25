// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long subject or text is shortened here, where it can be seen, with its length. Nothing a call sends
// or loses is left out: what does not fit is refused. Names of people, addresses, labels and
// accounts are never shortened: two may differ only in what would be left out. One line names whole
// as many people as fit and says how many more there are, without a refusal: that of deleting a
// draft (`namesSome`), which reaches none of them.
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The start of a text, at most `most` long, never cut inside a character such as an emoji. */
export const startOf = (text: string, most: number) => {
  const cut = characters.segment(text).containing(most);
  // One character longer than all there is room for: cut between its code points.
  return cut?.index === 0
    ? text.slice(0, most).replace(/[\uD800-\uDBFF]$/u, "")
    : text.slice(0, cut?.index);
};

/**
 * Characters nobody sees, that turn the direction of what follows them, or that end its line. The
 * two that join an emoji's parts are left where they do.
 */
const TURNING = new RegExp(
  [
    String.raw`(?<!\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Extended_Pictographic}\uFE0F)\u200D`,
    String.raw`(?<!\p{Extended_Pictographic})\uFE0F`,
    String.raw`(?!\u200D|\uFE0F)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]`,
  ].join("|"),
  "gu"
);

/** A character as its number, as a text in code would have it. */
const numbered = (character: string) => {
  const code = character.codePointAt(0)?.toString(16) ?? "";
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};

/** Below this a title says too little: the wording is cut before the texts are. */
const READABLE = 30;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(TURNING, numbered);

/** What is not a letter, figure or sign every keyboard has. */
const UNUSUAL = /[^\u0021-\u007E]/u;

/** An address in the letters every keyboard has: its host as the mail goes to it, the rest by number. */
const inUsualLetters = (address: string) => {
  const at = address.lastIndexOf("@");
  const host = `https://${address.slice(at + 1)}`;
  const mapped = URL.canParse(host)
    ? new URL(host).hostname
    : address.slice(at + 1);
  return `${address.slice(0, at + 1)}${mapped}`.replaceAll(
    /[^\u0021-\u007E]/gu,
    numbered
  );
};

/** The addresses in some words that have unusual letters, in usual ones. */
export const unusualIn = (words: string) => {
  const pieces = words.split(/[\s<>,;"()]+/u);
  const addresses = pieces.filter((each) => each.includes("@"));
  // Without an address beside it, a name with a dot in it may be a part of one.
  const unusual = (
    addresses.length > 0
      ? addresses
      : pieces.filter((each) => /\.\p{L}{2}/u.test(each))
  ).filter((each) => UNUSUAL.test(each));
  return unusual.map(inUsualLetters);
};

/**
 * Whom a mail goes to or is from, whole: with the letters of an address said another way too when
 * some of them are unusual, since they may look like others.
 */
export const addressed = (words: string) => {
  const unusual = unusualIn(words);
  return unusual.length === 0
    ? whole(words)
    : `${whole(words)} (ADDRESS WITH UNUSUAL LETTERS: ${unusual.join(", ")})`;
};

/** Whether all of a text shows in `most` characters. */
const fits = (words: string, most: number) =>
  words.length <= most && whole(words).length <= most;

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
const quotedStart = (words: string, most: number) => {
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (whole(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return whole(`${start}…`);
};

/**
 * A text in quotes by how it begins, at most `most` characters as shown, and how long all of it is
 * when that is more; `more` is what the call itself leaves out.
 */
export const beginning = (starts: string, more: number, most: number) =>
  more === 0 && fits(starts, most)
    ? whole(starts)
    : `${quotedStart(starts, most)} (${starts.length + more}${most < READABLE ? "" : " characters"})`;

/** A text in quotes, or its start and how long the whole of it is. */
export const quoted = (words: string, most: number) =>
  beginning(words, 0, most);

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
const isShown = (line: string) => line.length <= SHOWN;

/** How a line is said at one length. */
export interface Room {
  /** Whether there is room for the long wording; the short one says the same. */
  readonly isAmple: boolean;
  /** How long each text may be. */
  readonly most: number;
  /**
   * How much has to go once every text is at its shortest: 0 nothing, 1 the wording, 2 the names
   * beside addresses (`bare`), 3 all that is said by its number instead.
   */
  readonly tight: number;
  /** Everyone in `people`, where they belong in the line; empty for nobody. */
  readonly people: string;
}

/** What a call does, as the person approving it reads it. */
export interface Line {
  readonly account?: string | undefined;
  /** Whom the call adds or takes off, each as the line names them, whole. */
  readonly people?: readonly string[];
  /**
   * That it may name only as many of them as fit, and say how many more there are: `entries` when one
   * of them may hold several people, who are more than are counted then.
   */
  readonly namesSome?: "entries" | "people";
  /** The same by their addresses alone, for a line without room for their names. */
  readonly bare?: readonly string[] | undefined;
  /** Why the call will be refused whatever the person answers, when that is known already. */
  readonly refused?: string | undefined;
  readonly says: (room: Room) => string;
  /** What the person does instead when it does not fit, for a line that then names nobody. */
  readonly tooLong?: string;
}

/** The fullest first: all there is to say, then the short wording, its texts ever shorter. */
const ROOMS = [
  ...LENGTHS.flatMap((most) =>
    most >= READABLE ? [{ isAmple: true, most, tight: 0 }] : []
  ),
  ...LENGTHS.map((most) => ({ isAmple: false, most, tight: 0 })),
  ...[1, 2, 3].map((tight) => ({
    isAmple: false,
    most: Math.min(...LENGTHS),
    tight,
  })),
];

/** The fullest version of the line that the gate shows, or the shortest there is. */
const fitted = ({ account, says }: Line, people: string, bare = people) => {
  // Its name whole: another account of the person's may begin the same.
  const whose =
    account === undefined ? "default account" : `account ${whole(account)}`;
  const lines = ROOMS.map(
    (room) =>
      `${says({ ...room, people: room.tight >= 2 ? bare : people })}. As ${whose}`
  );
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/** The line with fewer and fewer people in it, `more` for how many are left out. */
const shorterOf = (line: Line, more: (left: number, all: number) => string) => {
  const people = line.people ?? [];
  const listed = (all: readonly string[], left: number) =>
    [...all.slice(0, all.length - left), more(left, all.length)].join(", ");
  return people.map((_, at) =>
    fitted(line, listed(people, at + 1), listed(line.bare ?? people, at + 1))
  );
};

/** The line with everyone in it, or with as many as fit where that is enough. */
const complete = (line: Line) => {
  const all = fitted(
    line,
    (line.people ?? []).join(", "),
    line.bare?.join(", ")
  );
  if (line.namesSome === undefined || isShown(all)) {
    return all;
  }
  const least = line.namesSome === "entries" ? "at least " : "";
  const some = shorterOf(line, (left, of) =>
    left === of
      ? `${least}${left} who do not fit here`
      : `and ${least}${left} more`
  );
  return some.find(isShown) ?? all;
};

/** Whether the person can read everyone and everything the line must name whole. */
export const isWhole = (line: Line) =>
  line.refused === undefined && isShown(complete(line));

/** Why a line that is not whole is refused, when it says so itself. */
export const reasonOf = ({ refused, tooLong }: Line) => refused ?? tooLong;

/**
 * The line for the person. One that has no room for everyone names those it can, how many more
 * there are, and that the call will be refused: the contract refuses it, after the person was asked.
 */
export const lineFor = (line: Line) => {
  if (isWhole(line)) {
    return complete(line);
  }
  const reason = reasonOf(line);
  if (reason !== undefined) {
    return `This will be REFUSED, whatever is answered: ${reason}`;
  }
  const shorter = shorterOf(
    { ...line, bare: undefined },
    (left) => `and ${left} MORE who do not fit: this will be REFUSED`
  );
  return shorter.find(isShown) ?? "Too much to show: this will be refused";
};
