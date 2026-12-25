// Letters and signs that pass for others. A name such as "exаmple", with a Cyrillic "а", reads as one the
// person knows and is another. Each keeps its place and gets its number beside it.

/** Letters of other alphabets that look like one of ours. */
const LOOKALIKES = new Set(
  "аекорсухіјѕһԁԛԝӏѵѡԍАВЕКМНОРСТУХІЈЅҺԌԚԜӀѴѠαικνορυχγωΑΒΕΖΗΙΚΜΝΟΡΤΥΧօսոցհզՕՍ"
);
const WORD = /[\p{L}\p{M}\p{N}_]+/gu;
const LATIN = /\p{Script=Latin}/u;
/** The alphabets with letters like ours. Others, such as Han, stand beside ours in plain writing. */
const OTHER =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Coptic}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Lisu}]/u;
/** Hardly anybody writes these, and most of their letters look like ours. */
const RARE = /[\p{Script=Coptic}\p{Script=Cherokee}\p{Script=Lisu}]/u;
/**
 * Signs and letters that pass for a slash, a hyphen, a colon, a semicolon, an exclamation mark, a bar,
 * g or a numeral. A longer dash is one only where a word starts with it, as an option of a command does.
 */
const SIGNS =
  /[\u{1C0}-\u{1C3}\u{261}\u{37E}\u{2010}-\u{2012}\u{2044}\u{2160}-\u{217F}\u{2212}\u{2215}\u{2216}\u{2236}\u{29F5}\u{29F8}\u{A789}\u{FE63}\u{1D400}-\u{1D7FF}]|(?<!\S)[\u{2013}\u{2014}](?=\S)/gu;
/** Wide forms of our letters, digits and signs. */
const WIDE = /[\u{FF01}-\u{FF5E}]/gu;
/** Beside these the wide signs of plain writing are the usual ones, a slash or a hyphen is not. */
const WRITTEN_WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const USUAL_WIDE = /[！（），：；？]/u;
/** So long a word of lookalikes alone is hardly one of its own language. */
const LONG_ENOUGH = 3;

const numbered = (letter: string) =>
  `${letter}[U+${(letter.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;

const passesForOurs = (letter: string) =>
  LOOKALIKES.has(letter) || RARE.test(letter);

/** Whether a text has a letter of another alphabet that nobody takes for ours, as real writing in it has. */
const isWrittenInIt = (text: string) =>
  (text.match(/\p{L}/gu) ?? []).some(
    (letter) => OTHER.test(letter) && !passesForOurs(letter)
  );

interface Around {
  /** Nothing in the whole text is plainly written in another alphabet. */
  readonly isOurs: boolean;
  readonly lineHasOurs: boolean;
  readonly lineIsOurs: boolean;
}

/** A word that mixes our letters with another alphabet's, or is made of nothing but lookalikes. */
const markedWord = (word: string, around: Around) => {
  const letters = word.match(/./gsu) ?? [];
  const others = letters.filter((letter) => OTHER.test(letter));
  if (others.length === 0) {
    return word;
  }
  const isMixed = letters.some((letter) => LATIN.test(letter));
  const isDisguised =
    others.every(passesForOurs) &&
    (around.isOurs ||
      around.lineIsOurs ||
      (around.lineHasOurs && others.length >= LONG_ENOUGH));
  return isMixed || isDisguised
    ? letters
        .map((letter) => (OTHER.test(letter) ? numbered(letter) : letter))
        .join("")
    : word;
};

/** The text with each letter and sign that passes for another marked with its number. */
export const oddLettersMarked = (text: string) => {
  const isOurs = !isWrittenInIt(text);
  return text
    .split("\n")
    .map((line) => {
      const around = {
        isOurs,
        lineHasOurs: LATIN.test(line),
        lineIsOurs: !isWrittenInIt(line),
      };
      const isWide = WRITTEN_WIDE.test(line);
      return line
        .replaceAll(WORD, (word) => markedWord(word, around))
        .replaceAll(SIGNS, numbered)
        .replaceAll(WIDE, (sign) =>
          isWide && USUAL_WIDE.test(sign) ? sign : numbered(sign)
        );
    })
    .join("\n");
};
