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

/** Rows as serviceRows gives them, by name, in the order picked. */
export const sorted = (
  rows: readonly ServiceRow[],
  sort: Sort
): readonly ServiceRow[] => {
  if (sort === "name") {
    return rows;
  }
  const first = new Set(rowsUnder(rows, sort));
  return [...first, ...rows.filter((row) => !first.has(row))];
};
