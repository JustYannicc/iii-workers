// Where a link leads, for the line a person approves: whole, with what is odd about its address.
import { address, exact, isOddAddress, line } from "person-approval/line";
import type { Said } from "person-approval/line";

/** Only signs of a keyboard, and no @. */
const PLAIN = /^[!-?A-~]*$/u;
/** A place in the file, a telephone number and such, with no web address behind it: no host to judge. */
const NO_HOST =
  /^(?:#|(?!https?:|ftp:|wss?:|mailto:)[a-z][a-z\d+-]*:(?!.*\/\/))/iu;

/** A place in the same file, whose name may have an @ or a blank. */
const IN_FILE = /^#[ -~]*$/u;
/**
 * A web address without its scheme and with an @ in its path, such as example.com/@ada: Google puts http://
 * before it, and read as it stands the @ would make a mail address of it.
 */
const WITHOUT_SCHEME =
  /^(?!#|\s*(?:[a-z][a-z\d+.-]*:\/\/|(?:ftp|https?|mailto|wss?):))[^@/?#\\]*[/?#\\][^@]*@/iu;

/**
 * What of a link is judged. Behind its ? a mail link has the subject and such, which is no part of the
 * address.
 */
export const judgedOf = (link: string): string =>
  WITHOUT_SCHEME.test(link)
    ? `http://${link}`
    : (/^mailto:[^?]*/iu.exec(link)?.[0] ?? link);

const hasNoHost = (link: string) =>
  IN_FILE.test(link) || (PLAIN.test(link) && NO_HOST.test(link));

/** Whether `linkSaid` says anything about one. */
export const isOddLink = (link: string) =>
  !hasNoHost(link) && isOddAddress(judgedOf(link));

/** A link, whole, with what is odd about its address. */
export const linkSaid = (link: string): Said => {
  if (!isOddLink(link)) {
    return exact(link);
  }
  const judged = judgedOf(link);
  return judged.length < link.length
    ? line`${address(judged)} with ${exact(link.slice(judged.length))}`
    : address(judged);
};
