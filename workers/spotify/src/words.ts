// A person's words in the line they approve. The gate cuts a line at 256 characters, so a long text
// is shortened here, where it can be seen, and never pushes out what the call does.
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters that turn the direction of what follows them, or end its line. */
const TURNING = /[\u0085\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu;

/** In quotes, with what could pass for the end of the text escaped. */
const escaped = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
export const quoted = (words: string, most = 60) => {
  if (words.length <= most && escaped(words).length <= most) {
    return escaped(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (escaped(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return escaped(`${start}…`);
};

/** Which account a call acts for. */
export const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${quoted(account, 24)}`;
