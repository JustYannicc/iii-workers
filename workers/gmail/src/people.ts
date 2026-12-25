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

/** A domain of letters, digits, `-` and `.`, which alone has another form to be written in. */
const PLAIN_DOMAIN = /^[\p{L}\p{M}\p{N}.-]+$/u;
/** A domain as it is compared: `münchen.example` and `xn--mnchen-3ya.example` are one. */
export const sameForm = (domain: string) => {
  const address = `https://${domain}`;
  return PLAIN_DOMAIN.test(domain) && URL.canParse(address)
    ? new URL(address).hostname
    : lower(domain);
};
/** The domain of somebody's address, as it is compared. */
export const domainOf = ({ address }: Person) =>
  sameForm(address.slice(address.lastIndexOf("@") + 1));

/** Everybody a mail goes to, each once however often they are named: first in To, then Cc, then Bcc. */
export const everybody = ({ bcc, cc, to }: Recipients) => {
  const seen = new Set<string>();
  const once = (entries: readonly string[]) => {
    const those: Person[] = [];
    for (const entry of entries) {
      const one = onePerson(entry);
      if (one === undefined) {
        continue;
      }
      // The same for every way to write this address.
      const key = `${lower(one.address.slice(0, one.address.lastIndexOf("@")))}@${domainOf(one)}`;
      if (!seen.has(key)) {
        seen.add(key);
        those.push(one);
      }
    }
    return those;
  };
  const inTo = once(to);
  const inCc = once(cc);
  const inBcc = once(bcc);
  return { all: [...inTo, ...inCc, ...inBcc], inBcc, inCc, inTo };
};

/** Whether an address may look like another one: it has a letter that not every keyboard has. */
export const isUnusual = ({ address }: Person) =>
  /[^\u0021-\u007E]/u.test(address);

/** An address with every such letter by its number: `ad[U+0430]m@example.com`. */
export const byNumber = ({ address }: Person) =>
  address.replaceAll(
    /[^\u0021-\u007E]/gu,
    (letter) =>
      `[U+${(letter.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`
  );
