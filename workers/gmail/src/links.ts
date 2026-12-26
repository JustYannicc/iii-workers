// Where the links of a mail lead, as a browser takes them. The words of a link are never held
// against it: whoever approves a mail is told of every place it leads to instead, which is true of an
// honest link and of any other. A place is said whole or not at all.

/** What a link that names no host of its own is read against. */
const NOWHERE = "nowhere.invalid";

/** Said of a link that leads somewhere only its reader's program could tell. */
export const UNREADABLE = "A LINK NOBODY CAN READ";

/** Said before the address of a link that a browser hands to another program. */
export const APP = "OPENS AN APP: ";

/** The longest target without a host that a person could read whole. */
const ENOUGH = 60;

/** A target as a browser reads it, one without a host against a host that is nowhere; null for none. */
const parsed = (address: string) => {
  if (URL.canParse(address)) {
    return new URL(address);
  }
  const base = `https://${NOWHERE}`;
  return URL.canParse(address, base) ? new URL(address, base) : null;
};

/** A web address wrapped by Google's own pages, as one gets it by copying a link from them. */
const isWrapped = ({ hostname, pathname, protocol }: URL) =>
  /^https?:$/u.test(protocol) &&
  /^(?:www\.)?google\.com$/u.test(hostname) &&
  pathname === "/url";
/**
 * The target of a link, unwrapped once where it is Google's own forwarding to another address: that one
 * is where whoever follows it arrives. With two targets, or none, nobody could say which, so it stays theirs.
 */
export const targetOf = (address: string) => {
  const target = parsed(address);
  if (target === null || !isWrapped(target)) {
    return target;
  }
  const { searchParams } = target;
  const [inside = "", ...others] = [
    ...searchParams.getAll("q"),
    ...searchParams.getAll("url"),
  ].filter((each) => each !== "");
  return others.length === 0 &&
    /^https?:\/\//iu.test(inside) &&
    URL.canParse(inside)
    ? new URL(inside)
    : target;
};

/** The fields of a mail link (RFC 6068) that name somebody it writes to. */
const PEOPLE = new Set(["bcc", "cc", "to"]);
/** And those that name nobody. With any other, nobody can say what a mail program makes of it. */
const HARMLESS = new Set(["body", "in-reply-to", "references", "subject"]);

/** Everybody a mail link writes to; null when a part of it cannot be read. */
const writtenTo = ({ hash, href }: URL): readonly string[] | null => {
  const address = href.slice("mailto:".length);
  const start = address.indexOf("?");
  const first = start === -1 ? address : address.slice(0, start);
  const fields = start === -1 ? [] : address.slice(start + 1).split("&");
  // A web address's slashes are no part of whom it writes to, though some write them.
  const all = [first.replace(/^\/+/u, "")];
  try {
    for (const field of fields) {
      const [name = "", ...value] = field.split("=");
      // The name of a field may be written in percent signs, as its value may.
      const known = decodeURIComponent(name).trim().toLowerCase();
      if (PEOPLE.has(known)) {
        all.push(value.join("="));
      } else if (!HARMLESS.has(known) && field !== "") {
        return null;
      }
    }
    return hash === ""
      ? all
          .flatMap((each) => decodeURIComponent(each).split(/[,;]/u))
          .flatMap((each) => each.trim() || [])
      : null;
  } catch {
    return null;
  }
};

/** The places a link leads to: its host, everybody it writes to, or what else it opens. */
export const placesOf = (href: string): readonly string[] => {
  const address = href.trim();
  // To a place in the mail itself.
  if (address.startsWith("#")) {
    return [];
  }
  const target = targetOf(address);
  if (target === null || target.hostname === NOWHERE) {
    return [UNREADABLE];
  }
  const { host, protocol } = target;
  if (protocol === "https:" || protocol === "http:") {
    return [host];
  }
  if (protocol === "mailto:") {
    const all = writtenTo(target) ?? [UNREADABLE];
    return all.length === 0 ? [protocol] : all;
  }
  // Whole or not at all: the program may take any part of it for where to go.
  if (target.href.length > ENOUGH) {
    return [UNREADABLE];
  }
  return [protocol === "tel:" ? target.href : `${APP}${target.href}`];
};
