// Everyone on a list in a line: by name while the names fit, and by their number where the line may
// count, which only a call that was shown whole does. Whoever stands for more than one person is
// never a number: whoever is not signed in is said by their account, whatever Confluence calls it.
import type { LineOf } from "atlassian";

import { ANYONE, GROUP, entriesSaid, hasId } from "./apart.ts";

const howMany = (count: number, one: string, several: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : several}`];

/** The account Confluence takes everyone who is not signed in for. */
const ANONYMOUS = "anonymous";
/** Whether an account id is that one, however it is written: Confluence might read it so too. */
export const isAnyone = (id: string | null | undefined) =>
  id?.trim().toLowerCase() === ANONYMOUS;

/** How many people and groups there are, `names` standing whole before them. */
export const numbers = (
  people: number,
  groups: number,
  names: readonly string[] = []
) =>
  [
    ...names,
    ...howMany(people, "person", "people"),
    ...howMany(groups, "group", "groups"),
  ].join(", ");

/** How many people and groups some entries are. */
const countedIn = (entries: readonly string[]) => {
  // Whoever has an id is one person, whatever their name reads like.
  const many = entries.filter((entry) => !hasId(entry));
  const anyone = many.filter((entry) => entry.startsWith(ANYONE));
  const groups = many.filter((entry) => entry.startsWith(GROUP)).length;
  const people = entries.length - anyone.length - groups;
  return numbers(people, groups, anyone);
};

/**
 * Everyone some entries name, each whole (`Ada Example can view`), or how many where the line counts.
 * `beside` are the account ids of whoever else stands in the line.
 */
export const everyoneIn = (
  entries: readonly string[],
  { counted }: Pick<LineOf<string>, "counted">,
  beside: readonly string[] = []
) => {
  if (entries.length === 0) {
    return "nobody";
  }
  return counted ? countedIn(entries) : entriesSaid(entries, beside);
};

/**
 * The same of lists on which one person can stand twice, for viewing and for editing: how many there
 * are for each right, `rights` being how an entry ends for one.
 */
export const everyoneByRight = (
  entries: readonly string[],
  call: Pick<LineOf<string>, "counted">,
  rights: readonly string[],
  beside: readonly string[] = []
) =>
  entries.length === 0 || !call.counted
    ? everyoneIn(entries, call, beside)
    : rights
        .flatMap((right) => {
          const these = entries.filter((entry) => entry.endsWith(right));
          return these.length === 0
            ? []
            : [
                `${countedIn(these.map((entry) => entry.slice(0, -right.length - 1)))} ${right}`,
              ];
        })
        .join(", ");
