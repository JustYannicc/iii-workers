// What an account goes by on the page, worked out once for every kind of service: what stands
// readable for it, in its row, in a label, in what the page says; and its emails and phone numbers,
// which are only ever drawn covered (one-flow/covered.tsx) or named in a question.
import { isOwnLabel } from "../../src/own-label.ts";
import { isPersonal } from "./personal.ts";

/** An account as its lists have it. */
export interface Listed {
  /** connect's fixed name for it. */
  readonly id: string;
  /** What it is called: the name the person gave it, else who it is, else its service's. */
  readonly name: string;
  /** Who it is at the service, where its name is another. */
  readonly who?: string | undefined;
  /** For a website that belongs to an app: who the app's accounts are, which can have named it. */
  readonly appNames?: readonly string[] | undefined;
}

export interface Called {
  /** What stands readable for it, and tells it from the others of its service. */
  readonly tag: string;
  /** Its emails and phone numbers, never drawn uncovered. */
  readonly details: readonly string[];
  /** The tag stands for its name, which is one of these details or was made from one. */
  readonly hidden?: true;
  /** Its names that were made from one of them, connect's fixed one among them: covered as well. */
  readonly made?: readonly string[];
}

/** What a service's only account goes by while its name is covered. */
const ALONE = "Account";

/** The shortest a name is cut to: labelFrom in src/keys.ts keeps 28 characters, Rename 32. */
const CUT = 27;

/**
 * Whether a name was made from a detail, cut and numbered or not: connect's fixed one often is, and
 * so is an email typed in Rename.
 */
const isMadeFrom = (name: string, detail: string): boolean => {
  const whole = detail
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  const fits =
    name !== "" &&
    (name === whole || (name.length >= CUT && whole.startsWith(name)));
  // A website's name can be numbered once more, after its app's account already was.
  const before = name.replace(/-\d+$/u, "");
  return fits || (before !== name && isMadeFrom(before, detail));
};

const NONE: readonly string[] = [];

const partsOf = ({ appNames = NONE, id, name, who }: Listed) => {
  const details = [...new Set([name, who ?? ""])].filter(isPersonal);
  const sources = [...details, ...appNames.filter(isPersonal)];
  const made = [...new Set([id, name])].filter((each) =>
    sources.some((detail) => isMadeFrom(each, detail))
  );
  return {
    details,
    isHidden: isPersonal(name) || made.includes(name),
    // The longer first: it can hold the other.
    made: made.toSorted((a, b) => b.length - a.length),
  };
};

/**
 * What each account of a service goes by. `listed`: all of them, in the order they were connected.
 * One whose name is covered is numbered in that order, past every number another one has already.
 */
export const calledAmong = (
  listed: readonly Listed[]
): ReadonlyMap<string, Called> => {
  const all = listed.map((each) => ({ ...each, ...partsOf(each) }));
  const taken = new Set(
    all.flatMap(({ isHidden, name }) => (isHidden ? [] : [name]))
  );
  // The one called Account alone is the first.
  let number = taken.has(ALONE) ? 1 : 0;
  const next = (): string => {
    if (all.length === 1) {
      return ALONE;
    }
    do {
      number += 1;
    } while (taken.has(`${ALONE} ${number}`));
    return `${ALONE} ${number}`;
  };
  return new Map(
    all.map(({ details, id, isHidden, made, name }) => [
      id,
      {
        details,
        tag: isHidden ? next() : name,
        ...(isHidden && { hidden: true as const }),
        ...(made.length > 0 && { made }),
      },
    ])
  );
};

/**
 * Where an account stands among its service's by connect's own name for it (main, main-2), for a
 * list that doesn't say when each was connected.
 */
export const labelNumber = (label: string): number =>
  isOwnLabel(label) ? Number(/\d+$/u.exec(label)?.[0] ?? 1) : 1;

/** For the row: kept only where something of it is covered. */
export const withCalled = (called: Called): { readonly called?: Called } =>
  called.details.length === 0 && called.made === undefined ? {} : { called };

/** One with nothing to cover. */
export const openly = (tag: string): Called => ({ details: [], tag });

/**
 * How the page's messages name it: `alone` for a service's only account while its name is covered,
 * which "Account" would say nothing of.
 */
export const aloud = ({ hidden, tag }: Called, alone: string): string =>
  hidden === true && tag === ALONE ? alone : tag;

/**
 * How a question before something that can't be taken back names it: with its details, since nobody
 * should have to guess there. `live`: on a stream or a shared screen, by its tag alone.
 */
export const inQuestion = (called: Called, live: boolean): string => {
  const { details, tag } = called;
  const named = details.join(", ");
  if (live || named === "") {
    return tag;
  }
  const own = aloud(called, "");
  return own === "" ? named : `${own} (${named})`;
};
