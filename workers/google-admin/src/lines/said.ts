// How a call's fields are said in the line a person approves: each by its own words, so that a new
// field does not compile until it has some.
import { Struct } from "effect";
import type { Whole } from "person-approval/line";

import { quoted, whole } from "../words.ts";
import type { Line } from "../words.ts";

type Part = string | undefined;

export const joined = (parts: readonly Part[]) =>
  parts.filter((part) => part !== undefined && part !== "").join(", ");

type Sayings<Given> = {
  readonly [Field in keyof Given]-?: (
    value: NonNullable<Given[Field]>,
    most: number
  ) => string;
};

/** Every field given, in the order of its sayings. */
export const said = <Given extends object>(
  sayings: NoInfer<Sayings<Given>>,
  given: Given,
  most: number
) =>
  joined(
    Struct.keys(sayings).map((field) => {
      const value = given[field];
      return value === undefined || value === null
        ? undefined
        : sayings[field](value, most);
    })
  );

/** A free text, cut where it can be seen when it is long. For a name `inQuotes` is `whole`. */
export const text =
  (name: string, inQuotes?: Whole) => (value: string, most: number) =>
    `${name} ${quoted(value, most, inQuotes)}`;

/** A name, an address or a path, never cut. */
export const exact = (name: string) => (value: string) =>
  `${name} ${whole(value)}`;

/** One wording for true and one for false. */
export const either =
  (yes: string, no: string) =>
  (value: boolean): string =>
    value ? yes : no;

/** Something Google knows by an id, as the person knows it: its name whole, or that it has none. */
export const named = (name: string | null) =>
  name === null ? "no name" : whole(name);

const SHORT = 8;
/** How an id ends: it tells apart what goes by the same name. */
export const ending = (id: string) =>
  whole(id.length > SHORT ? `…${id.slice(-SHORT)}` : id);

/**
 * A list by what is new in it, each with the one it comes after, or in short its place, and how
 * many of it stay as they are; `shown` and `added` hold the same texts.
 */
export const newSaid = (
  shown: readonly string[],
  added: readonly string[],
  isAmple = true
) => {
  const left = [...added];
  const runs: { readonly at: number; readonly names: string[] }[] = [];
  for (const [at, each] of shown.entries()) {
    const found = left.indexOf(each);
    if (found !== -1) {
      left.splice(found, 1);
      const last = runs.at(-1);
      if (last !== undefined && last.at + last.names.length === at) {
        last.names.push(each);
      } else {
        runs.push({ at, names: [each] });
      }
    }
  }
  const fresh = runs.map(({ at, names }) => {
    if (!isAmple) {
      return names
        .map((name, by) => `${name} as no. ${at + by + 1}`)
        .join(", ");
    }
    return `${names.join(", ")} ${at === 0 ? "first" : `after ${shown[at - 1] ?? ""}`}`;
  });
  return `${runs.length === 0 ? "nothing new" : `new ${fresh.join(", ")}`}, ${shown.length - added.length} stay${isAmple ? " as they are" : ""}`;
};

/** The line of a call as an account, from what it does. */
export const lineOf =
  <Input extends { readonly account?: string | undefined }>(
    says: (input: Input, most: number, isAmple: boolean) => string
  ) =>
  (input: Input): Line => ({
    account: input.account,
    says: ({ isAmple, most }) => says(input, most, isAmple),
  });

/** The line of what is never done here, or not yet: nothing would come of a yes. */
export const refusedLine = (does: string) =>
  lineOf(() => `${does}: this will be refused, whatever you decide`);
