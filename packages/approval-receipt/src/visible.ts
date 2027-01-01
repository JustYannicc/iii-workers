// How to show hidden characters in the words a person is asked to approve.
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

/**
 * Words with all that `UNSEEN_IN_TEXTS` finds by its number: for a whole line too, whose own words have
 * none of it, so that whatever is left in one came from a value.
 */
export const unseenInText = (words: string) =>
  words.replaceAll(
    UNSEEN_IN_TEXTS,
    (found, stays?: string) => stays ?? numbered(found)
  );

/**
 * What stands in quotes already, such as a value as JSON, with what nobody sees in a name by its number:
 * for a value that may name something.
 */
export const unseenInJson = (json: string) =>
  json.replaceAll(UNSEEN_IN_NAMES, numbered);
