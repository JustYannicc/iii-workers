// A note too long for one message, in parts. Networks take no more than about 4,000 characters in one
// (Telegram: 4,096), and who sends a note is often a worker with nobody there to make it shorter: so it
// arrives in parts rather than cut, or not at all.

/** Below what every network here takes. */
const LONGEST = 4000;
/** More messages than this are no note; of a longer one the middle is left out, and it says so. */
const MOST_PARTS = 10;
/** Leads every part but the first: it goes on, and no part begins with what a bridge takes as an order. */
const GOES_ON = "… ";
const LEFT_OUT = "\n[… the middle of this note is left out …]\n";

/** Without the half of a character that a cut left at either end. */
const wholeAt = (text: string) =>
  text.replaceAll(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "");

/** Where to end a part: after a line or a word, else anywhere but inside one character. */
const endOf = (text: string) => {
  const start = text.slice(0, LONGEST);
  const [line, word] = [start.lastIndexOf("\n"), start.lastIndexOf(" ")];
  const end = line > LONGEST / 2 ? line : word;
  if (end > LONGEST / 2) {
    return end;
  }
  return /[\uD800-\uDBFF]$/u.test(start) ? LONGEST - 1 : LONGEST;
};

/** The text as messages, in order: the text itself where one holds it, else without the space around it. */
export const inParts = (note: string): readonly string[] => {
  const text = note.length > LONGEST ? note.trim() || note : note;
  // Each part may end up to half early, so this many characters always fit.
  const most = (MOST_PARTS * LONGEST) / 2;
  let rest =
    text.length > most
      ? [
          text.slice(0, most / 2),
          text.slice(-most / 2 + LEFT_OUT.length + MOST_PARTS * GOES_ON.length),
        ]
          .map((each) => wholeAt(each).trim())
          .join(LEFT_OUT)
      : text;
  const parts: string[] = [];
  while (rest.length > LONGEST) {
    const end = endOf(rest);
    parts.push(rest.slice(0, end).trimEnd());
    rest = `${GOES_ON}${rest.slice(end).trimStart()}`;
  }
  return [...parts, rest];
};
