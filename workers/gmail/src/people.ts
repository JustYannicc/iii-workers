// Whom a mail goes to, as far as its To, Cc and Bcc surely say. Programs write these headers in ways
// that leave several people in one entry (a comment with a quote in it, semicolons between them), and a
// line that took the last address of it would hide the others.

/** One address: two parts at one `@`, with nothing in them that could end it or begin another. */
const ADDRESS =
  /^(?!.*=\?)[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+@[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+$/u;
/** A name and what stands in the last angle brackets. */
const NAMED = /^(?<name>.*)<(?<address>[^<>]*)>$/su;
/** An at sign, as any program may read one. */
const AT = /[@\uFE6B\uFF20]/u;
export const hasAt = (words: string) => AT.test(words);

/**
 * What parts people in a header without an `@`: a semicolon, or a comma a quote or bracket kept. Read
 * from the start and only once, so that a name full of quotes takes no longer than any other.
 */
const PARTS = /^[^"<]*["<].*,|;/su;

export interface Person {
  readonly address: string;
}

/** A to Z alone in small letters: `toLowerCase` makes a k of the Kelvin sign too. */
export const lower = (words: string) =>
  words.replaceAll(/[A-Z]+/gu, (letters) => letters.toLowerCase());

/** Whether a name says its own address again, as `'ada@example.com'` or `Ada (ada@example.com)`. */
const saysAgain = (name: string, address: string) => {
  const words = lower(name.trim().replace(/^'(?<inner>.*)'$/su, "$<inner>"));
  const same = lower(address);
  const inBrackets = `(${same})`;
  return (
    words === same ||
    (words.endsWith(inBrackets) && !AT.test(words.slice(0, -inBrackets.length)))
  );
};

/**
 * The one person an entry names, by an address alone or as `name <address>`; undefined for one that
 * could be read as anybody else besides, such as a name with another address in it.
 */
export const onePerson = (entry: string): Person | undefined => {
  const { address = entry, name = "" } = NAMED.exec(entry)?.groups ?? {};
  return !ADDRESS.test(address) ||
    PARTS.test(name) ||
    (AT.test(name) && !saysAgain(name, address))
    ? undefined
    : { address };
};

/** The address alone of somebody named with it; all of an entry that is not surely one person. */
export const addressOf = (entry: string) => onePerson(entry)?.address ?? entry;

interface Recipients {
  readonly bcc: readonly string[];
  readonly cc: readonly string[];
  readonly to: readonly string[];
}

/** Whether every entry is surely one person, so that they can be counted. */
export const isCountable = ({ bcc, cc, to }: Recipients) =>
  [...to, ...cc, ...bcc].every((entry) => onePerson(entry) !== undefined);
