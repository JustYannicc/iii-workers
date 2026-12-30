// Which lines of a text are a signature or another mail, by how mail programs write them where nothing
// marks them: the line "-- ", lines that begin with >, and what stands above a mail forwarded.

/** A part of a mail that goes as a whole. */
export interface Block {
  /** Whether kindsIn counts it too, by the tag it is in. */
  readonly isMarked: boolean;
  readonly kind: "indented" | "quoted" | "signature";
}

/** A line as it is read, and the block it is in. */
export interface Line {
  /** The line without the words of links, which lead where the link does. */
  readonly beside: string;
  block: Block | null;
  readonly text: string;
}

/** Between dashes, what a mail program writes above a mail it forwards or answers. */
const DASHED = /^-{5,}\s*(?<title>\p{L}[^-]{0,60}?)\s*-{5,}$/u;
const SENDER = /^[\s*]*(?:From|Von|De|Da|Van|Fr\u00E5n|Fra|Od)\s?:/iu;
const SUBJECT =
  /^[\s*]*(?:Subject|Betreff|Objet|Asunto|Assunto|Oggetto|Onderwerp|\u00C4mne|Emne|Temat)\s?:/iu;

/** How a line above a quote begins, "On Monday, Ada wrote:", and what is in it. */
const OPENS = /^\s*(?:On|Am|Le|El|Em|Il|Op|Den|W dniu)\s/iu;
const WROTE =
  /\S@\S|(?<!\p{L})(?:wrote|writes|schrieb|schreef|escribi\u00F3|escreveu|scritto|skrev|\u00E9crit|napisa\u0142)(?!\p{L})/iu;

/**
 * Whether lines from `at` on say who wrote the mail below, and when, and it stands there without any
 * mark: with one, it ends where its marks do.
 */
const isUnmarkedAt = (lines: readonly Line[], at: number) =>
  OPENS.test(lines[at]?.text ?? "") &&
  [1, 2, 3].some((count) => {
    const above = lines.slice(at, at + count);
    const said = above.map(({ text }) => text.trim()).join(" ");
    const below = lines
      .slice(at + count)
      .find(({ text }) => text.trim() !== "");
    return (
      above.every(({ block, text }) => block === null && text.trim() !== "") &&
      said.endsWith(":") &&
      /[\d@]/u.test(said) &&
      WROTE.test(said) &&
      below?.block === null &&
      !/^\s*>/u.test(below.text)
    );
  });

/** Whether another mail begins with line `at` and goes on to the end, by its first lines. */
const isMailAt = (lines: readonly Line[], at: number) => {
  const text = (lines[at]?.text ?? "").trim();
  const below = () => lines.slice(at + 1, at + 9).map((line) => line.text);
  const title = DASHED.exec(text)?.groups?.title;
  if (title !== undefined) {
    // This worker's own line, and Gmail's, whatever the mail says of itself below it.
    return (
      /^Forwarded message$/iu.test(title) ||
      below().some((each) => SENDER.test(each))
    );
  }
  return (
    /^Begin forwarded message:$/iu.test(text) ||
    isUnmarkedAt(lines, at) ||
    (SENDER.test(text) && below().some((each) => SUBJECT.test(each)))
  );
};

const markMail = (lines: readonly Line[]) => {
  const first = lines.findIndex(
    ({ block }, at) => block === null && isMailAt(lines, at)
  );
  const block: Block = { isMarked: false, kind: "quoted" };
  for (const line of first === -1 ? [] : lines.slice(first)) {
    line.block ??= block;
  }
};

const isQuote = (line: Line | undefined) =>
  line?.block === null && /^\s*>/u.test(line.text);
/** A figure that something is more than, as in "> 5 people". */
const MORE_THAN = /^\s*>\s*=?\s*[-+~]?\s*\p{Sc}?\s*\d/u;

/** The lines above line `at` that say whose mail is quoted there; none where nothing does. */
const introducing = (lines: readonly Line[], at: number): readonly Line[] => {
  let last = at - 1;
  while (last > at - 3 && lines[last]?.text.trim() === "") {
    last -= 1;
  }
  // A long one is broken, twice at the most.
  for (const first of [last - 2, last - 1, last]) {
    const above = first < 0 ? [] : lines.slice(first, last + 1);
    const said = above.map(({ text }) => text.trim());
    if (
      above.length > 0 &&
      above.every(({ block }) => block === null) &&
      said.every((text, place) =>
        place === said.length - 1
          ? text.endsWith(":")
          : !/(?:^|[.!?:])$/u.test(text)
      ) &&
      WROTE.test(said.join(" ")) &&
      (first === last || OPENS.test(said[0] ?? ""))
    ) {
      return above;
    }
  }
  return [];
};

/** Lines that begin with >, with who wrote them: one mail, though answers may stand between them. */
const markQuotes = (lines: readonly Line[]) => {
  const block: Block = { isMarked: false, kind: "quoted" };
  let end = 0;
  for (let at = 0; at < lines.length; at = end + 1) {
    end = at;
    while (isQuote(lines[end])) {
      end += 1;
    }
    const quote = lines.slice(at, end);
    const above = quote.length === 0 ? [] : introducing(lines, at);
    const isFigure = quote.length === 1 && MORE_THAN.test(quote[0]?.text ?? "");
    for (const line of isFigure && above.length === 0
      ? []
      : [...above, ...quote]) {
      line.block = block;
    }
  }
};

/** What follows a line "-- ", up to the next block. Some programs take the blank at its end away. */
const markSignatures = (lines: readonly Line[]) => {
  let block: Block | null = null;
  for (const line of lines) {
    if (line.block !== null) {
      block = null;
    } else if (/^\s*--\s*$/u.test(line.text)) {
      block = { isMarked: false, kind: "signature" };
    } else {
      line.block = block;
    }
  }
};

/** Finds the blocks in the lines that are in none yet. */
export const markBlocks = (lines: readonly Line[]) => {
  markMail(lines);
  markQuotes(lines);
  markSignatures(lines);
};
