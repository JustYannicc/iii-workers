// What a role of Operations lets somebody do. A role has many rights, so the line says "may" once
// for all it grants and "may not" once for all it takes away.
import { whole } from "atlassian";

/** How a name says the role this one is made from, a right it grants, and one it takes away. */
export const LIKE = "like ";
export const MAY = "may ";
export const MAY_NOT = "may not ";

const RIGHT = /^[\w-]+$/u;
const plainOr = (right: string) => (RIGHT.test(right) ? right : whole(right));

/** `like user; may alert-action, alert-create; may not alert-delete`. */
export const rightsSaid = (names: readonly string[]) => {
  const groups = new Map<string, string[]>([
    [LIKE, []],
    [MAY, []],
    [MAY_NOT, []],
  ]);
  const others: string[] = [];
  for (const name of names) {
    // The longer word first: what one may not do also begins with "may".
    const word = [MAY_NOT, MAY, LIKE].find((each) => name.startsWith(each));
    const group = word === undefined ? undefined : groups.get(word);
    (group ?? others).push(plainOr(name.slice(word?.length ?? 0)));
  }
  return [
    ...[...groups].flatMap(([word, rights]) =>
      rights.length === 0 ? [] : [`${word}${rights.join(", ")}`]
    ),
    ...others,
  ].join("; ");
};
