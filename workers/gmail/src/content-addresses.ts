// The addresses in a mail's text and links, each in one form, so that the same one is found again
// when somebody writes it with or without its scheme, or as a link instead of in the text.

/** What a mail program puts before an address when it makes a link of it. */
const SCHEME = /^(?:https?:\/\/|\/\/|mailto:|tel:)/iu;

const readable = (address: string) => {
  try {
    return decodeURI(address);
  } catch {
    return address;
  }
};

/** An address as it is held against others: no scheme, its host in small letters, no slash at its end. */
export const sameAddress = (address: string) => {
  const whole = readable(address.trim().replaceAll(/[\t\r\n]/gu, "")).replace(
    SCHEME,
    ""
  );
  const end = whole.search(/[/?#]/u);
  const host = end === -1 ? whole : whole.slice(0, end);
  const rest = end === -1 ? "" : whole.slice(end);
  return `${host.toLowerCase()}${rest.replace(/\/$/u, "").replace(/^\/(?=[?#])/u, "")}`;
};

/** Where an address begins that says itself that it is one. */
const BEGINS = /(?:https?:\/\/|ftp:\/\/|www\.|mailto:|tel:)[^\s]/iu;
const BEFORE = /^[([{*'\u2018\u201C\u201E\u00AB]+/u;
const AFTER = new Set(".,;:!?*'\u2019\u201D\u201C\u00BB\u2026");
const CLOSING = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);

/** How often each sign is in a word. */
const signsIn = (word: string) => {
  const counts = new Map<string, number>();
  for (const sign of word) {
    counts.set(sign, (counts.get(sign) ?? 0) + 1);
  }
  return counts;
};

/** An address without the signs of the sentence around it; a bracket it opens itself stays. */
const withoutSigns = (written: string) => {
  const counts = signsIn(written);
  const count = (sign: string) => counts.get(sign) ?? 0;
  let end = written.length;
  for (; end > 0; end -= 1) {
    const last = written[end - 1] ?? "";
    const opens = CLOSING.get(last);
    const isClosing = opens !== undefined && count(last) > count(opens);
    if (!AFTER.has(last) && !isClosing) {
      break;
    }
    counts.set(last, count(last) - 1);
  }
  return written.slice(0, end);
};

const MAIL = /^[^\s@:/]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}$/u;
const HOST =
  /^(?:[\p{L}\p{N}-]{1,63}\.){1,8}(?<ending>\p{L}{2,24})(?::\d{1,5})?(?<path>[/?#].*)?$/u;
/**
 * Endings by which a name alone, such as example.com, is taken for an address: a file's name and a
 * missing blank after a full stop look the same with others.
 */
const ENDINGS = new Set(
  "app at biz ch com de dev edu eu fr gov info io li net nl org uk".split(" ")
);

/** Whether a word is an address though it does not say so; `isAny` takes every one that could be. */
const isAddress = (word: string, isAny: boolean) => {
  if (MAIL.test(word)) {
    return true;
  }
  const groups = HOST.exec(word)?.groups;
  return (
    groups !== undefined &&
    (isAny ||
      groups.path !== undefined ||
      ENDINGS.has((groups.ending ?? "").toLowerCase()))
  );
};

/** What stands between two words, or between two addresses without a blank. */
const APART = /[\s<>"]+|[,;|](?=https?:\/\/|www\.)/iu;

/** Every address in a text, as `sameAddress` has it. */
export const addressesIn = (text: string, isAny = false): readonly string[] =>
  text.split(APART).flatMap((word) => {
    const at = word.search(BEGINS);
    if (at !== -1) {
      return [sameAddress(withoutSigns(word.slice(at)))];
    }
    return word
      .split(/[,;|]/u)
      .map((each) => withoutSigns(each.replace(BEFORE, "")))
      .filter((each) => isAddress(each, isAny))
      .map(sameAddress);
  });
