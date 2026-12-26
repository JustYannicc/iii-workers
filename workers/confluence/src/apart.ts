// Two people can share a name. Whoever stands on a list is told by name, and with their account id where
// another on the list or in the call could be meant: a call carries the whole id there, so that it is
// held to exactly that account, and the line shows the end of it.
import { shownId, whole } from "atlassian";

/** How an entry has the id behind a name: `Ada Example (id 712020:5b10) can edit`. */
const WITH_ID =
  /^(?<name>.*) \(id (?<id>\S+)\)(?<can>(?: can (?:edit|view))?)$/su;
/** Whether an entry has an account id, which only a person's has. */
export const hasId = (entry: string) => WITH_ID.test(entry);
/** The account ids some entries have. */
export const idsIn = (entries: readonly string[]) =>
  entries.flatMap((entry) => WITH_ID.exec(entry)?.groups?.id ?? []);

/** How a list names a group, and whoever is not signed in. */
export const GROUP = "the group ";
export const ANYONE = "ANYONE ON THE INTERNET";

/** What the descriptions of such lists say of it. */
export const BY_ID = `Where two of these people, or one of them and somebody else in the call, have names that read the same (capitals, spaces and invisible signs aside), the whole account id stands behind each, as in: Ada Example (id 712020:5b10) can edit. So it does behind a person's name that is empty, mixes Latin letters with Greek or Cyrillic ones, ends in an id like this, is another account's id, or starts like a group here or with ${ANYONE}. Whoever Confluence gives no name for, or no longer has, stands there by the account id alone, as in: 712020:5b10 can view; such a group as: the group 5b10 can view.`;

interface Somebody {
  readonly id: string;
  readonly name: string;
}
/** A name as somebody reads it: capitals, wide letters and signs nobody sees tell nobody apart. */
const asRead = (name: string) =>
  name
    .replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFKC")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .toLowerCase();

const LATIN = /\p{Script=Latin}/u;
/** The scripts with the most letters that look like Latin ones. */
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
const LIKE_AN_ID = /\(id [^)]*\)$/u;
/** Whether a person's name reads like something else: a group, everybody, a name with an id, nobody. */
const readsAsAnother = (name: string) => {
  const read = asRead(name);
  return (
    read === "" ||
    read.startsWith(GROUP) ||
    read.startsWith(ANYONE.toLowerCase()) ||
    LIKE_AN_ID.test(read) ||
    (LATIN.test(read) && LOOKS_LATIN.test(read))
  );
};

/** An account id: where Confluence has no name for somebody, theirs stands in its place. */
const ACCOUNT_ID = /^(?:\w+:)?[\da-f-]{8,}$/iu;
/** Whether a name reads like an account id: where it is not their own, theirs has to stand behind it. */
const isLikeAnId = (name: string) => ACCOUNT_ID.test(asRead(name));

/**
 * How each of `people` is called among them: by name, and with the id where another one's reads the
 * same, or where the name reads like something else.
 */
export const toldApart = (people: readonly Somebody[]) => {
  const holders = new Map<string, Set<string>>();
  for (const { id, name } of people) {
    const ids = holders.get(asRead(name)) ?? new Set();
    holders.set(asRead(name), ids.add(id));
  }
  return ({ id, name }: Somebody) =>
    (holders.get(asRead(name))?.size ?? 0) > 1 ||
    readsAsAnother(name) ||
    (name !== id && isLikeAnId(name))
      ? `${name} (id ${id})`
      : name;
};

const entrySaid = (
  entry: string,
  id: (whole: string) => string,
  withId = WITH_ID
) => {
  const groups = withId.exec(entry)?.groups;
  return groups?.name === undefined || groups.id === undefined
    ? whole(entry)
    : `${whole(groups.name)} (id ${id(groups.id)})${groups.can}`;
};
/**
 * Some entries for a line, each whole: of an id its end, or all of it where two end alike, one of
 * them somebody `beside`, who stands elsewhere in the same line.
 */
export const entriesSaid = (
  entries: readonly string[],
  beside: readonly string[] = []
) => {
  const short = entries.map((entry) => entrySaid(entry, shownId));
  const ids = new Set([...beside, ...idsIn(entries)]);
  const isClear =
    new Set(short).size === new Set(entries).size &&
    new Set([...ids].map(shownId)).size === ids.size;
  return (
    isClear ? short : entries.map((entry) => entrySaid(entry, (id) => id))
  ).join(", ");
};

/** Whose right in a space, and which: `Ada Example (id 712020:5b10): delete page`. */
const RIGHT_WITH_ID =
  /^(?<name>.*) \(id (?<id>\S+)\)(?<can>: [\w-]+ [\w-]+)$/su;
/** A right in a space for a line: of whose account id its end. */
export const rightSaid = (right: string) =>
  entrySaid(right, shownId, RIGHT_WITH_ID);
/** Whether it says whose it is: a person's has their id, a group's and everybody's need none. */
export const saysWhose = (right: string) =>
  RIGHT_WITH_ID.test(right) ||
  right.startsWith(GROUP) ||
  right.startsWith(`${ANYONE}: `);

const nameIn = (entry: string) => entry.replace(/ can (?:edit|view)$/u, "");
/**
 * The first name in `entries` that needs an id behind it and has none: it stands there twice, or
 * `others` have it too, or it reads like something else; undefined when each tells who it is.
 */
export const unclearName = (
  entries: readonly string[],
  others: readonly string[] = []
) => {
  // Somebody whose name reads like a group's or like everybody's always has their id.
  const taken = new Set(
    others.flatMap((name) => (readsAsAnother(name) ? [] : [asRead(name)]))
  );
  const entry = entries.find((each, at) => {
    const name = nameIn(each);
    return (
      !hasId(each) &&
      (entries.indexOf(each) < at ||
        taken.has(asRead(name)) ||
        (readsAsAnother(name) && !name.startsWith(GROUP) && name !== ANYONE))
    );
  });
  return entry === undefined ? undefined : nameIn(entry);
};
/** The first name in `entries` with an id that it would not need if it stood there alone. */
export const needlessId = (entries: readonly string[]) =>
  entries
    .map((entry) => WITH_ID.exec(entry)?.groups?.name)
    .find(
      (name) => name !== undefined && !readsAsAnother(name) && !isLikeAnId(name)
    );
