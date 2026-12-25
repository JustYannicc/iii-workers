// Whom a mail goes to, as far as its To, Cc and Bcc surely say. Programs write these headers in ways
// that leave several people in one entry (a comment with a quote in it, semicolons between them), and a
// line that took the last address of it would hide the others.

/** One address: two parts at one `@`, with nothing in them that could end it or begin another. */
const ADDRESS =
  /^[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+@[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+$/u;
/** A name and what stands in the last angle brackets. */
const NAMED = /^(?<name>.*)<(?<address>[^<>]*)>$/su;
/** An at sign, as any program may read one. */
const AT = /[@\uFE6B\uFF20]/u;

/** A domain of letters, digits, `-` and `.`, which alone has another form to be written in. */
const PLAIN_DOMAIN = /^[\p{L}\p{M}\p{N}.-]+$/u;
/** A domain as it is compared: `münchen.example` and `xn--mnchen-3ya.example` are one. */
export const sameForm = (domain: string) => {
  const address = `https://${domain}`;
  return PLAIN_DOMAIN.test(domain) && URL.canParse(address)
    ? new URL(address).hostname
    : domain.toLowerCase();
};

export interface Person {
  readonly address: string;
  readonly domain: string;
  /** The same for every way to write this address. */
  readonly key: string;
}

/**
 * The one person an entry names, by an address alone or as `name <address>`; undefined for one that
 * could be read as anybody else besides, such as a name with another address in it.
 */
export const onePerson = (entry: string): Person | undefined => {
  const { address = entry, name = "" } = NAMED.exec(entry)?.groups ?? {};
  const isNamedSo = name.trim().toLowerCase() === address.toLowerCase();
  if (!ADDRESS.test(address) || (AT.test(name) && !isNamedSo)) {
    return undefined;
  }
  const at = address.lastIndexOf("@");
  const domain = sameForm(address.slice(at + 1));
  return {
    address,
    domain,
    key: `${address.slice(0, at).toLowerCase()}@${domain}`,
  };
};

interface Recipients {
  readonly bcc: readonly string[];
  readonly cc: readonly string[];
  readonly to: readonly string[];
}

/** Whether every entry is surely one person, so that they can be counted. */
export const isCountable = ({ bcc, cc, to }: Recipients) =>
  [...to, ...cc, ...bcc].every((entry) => onePerson(entry) !== undefined);

/** Everybody a mail goes to, each once however often they are named: first in To, then Cc, then Bcc. */
export const everybody = ({ bcc, cc, to }: Recipients) => {
  const seen = new Set<string>();
  const once = (entries: readonly string[]) => {
    const those: Person[] = [];
    for (const entry of entries) {
      const one = onePerson(entry);
      if (one !== undefined && !seen.has(one.key)) {
        seen.add(one.key);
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
