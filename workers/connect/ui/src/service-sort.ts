// The order the services are listed in: by name, or the connected or waiting ones first and by name
// within them. Kept in this browser, so the page opens the way the person left it.
import { rowsUnder } from "./service-list.ts";
import type { ServiceRow } from "./service-list.ts";

export const SORTS = [
  { label: "Name", value: "name" },
  { label: "Connected first", value: "connected" },
  { label: "Needs attention first", value: "attention" },
] as const;

export type Sort = (typeof SORTS)[number]["value"];

const KEPT_AS = "connect.services-sort";

const known = (value: string | null): Sort =>
  SORTS.find((each) => each.value === value)?.value ?? "name";

/** The order chosen last in this browser; by name where it keeps nothing or cannot say. */
export const keptSort = (): Sort => {
  try {
    return known(localStorage.getItem(KEPT_AS));
  } catch {
    return "name";
  }
};

export const keepSort = (sort: Sort): void => {
  try {
    localStorage.setItem(KEPT_AS, sort);
  } catch {
    // A browser that keeps nothing: the choice holds until the page closes.
  }
};

/** Which rows were put first, by name, for the order, tab and search the person chose. */
export interface Places {
  readonly chosen: string;
  readonly first: ReadonlyMap<string, boolean>;
}

/**
 * Where each row belongs: a row keeps the place it had when the person chose this order, tab or
 * search, so one they are signing in on never moves away under them. The same object as `before`
 * when nothing is new. With Needs attention first, those `asks` names are put first too: an account
 * that ends soon needs its person as one that stopped working does.
 */
export const placesOf = (
  rows: readonly ServiceRow[],
  sort: Sort,
  chosen: string,
  before?: Places,
  asks: (row: ServiceRow) => boolean = () => false
): Places => {
  const kept = before?.chosen === chosen ? before : undefined;
  if (kept !== undefined && rows.every((row) => kept.first.has(row.name))) {
    return kept;
  }
  const now = new Set(sort === "name" ? [] : rowsUnder(rows, sort));
  return {
    chosen,
    first: new Map([
      ...rows.map(
        (row) =>
          [
            row.name,
            now.has(row) || (sort === "attention" && asks(row)),
          ] as const
      ),
      ...(kept?.first ?? []),
    ]),
  };
};

/** Rows as serviceRows gives them, by name, with those put first ahead. */
export const sorted = (
  rows: readonly ServiceRow[],
  { first }: Places
): readonly ServiceRow[] => [
  ...rows.filter((row) => first.get(row.name) === true),
  ...rows.filter((row) => first.get(row.name) !== true),
];
