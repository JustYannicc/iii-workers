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
  /** Those whose accounts were not read yet: each gets its place once they are, and no other moves. */
  readonly unread: ReadonlySet<string>;
}

/** Whether a row waits for the accounts of an MCP server, which come from a list of their own. */
const isUnread = (row: ServiceRow): boolean =>
  row.mcp.some(
    ({ manual, row: read }) => manual === undefined && read === undefined
  );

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
  const placed = (row: ServiceRow): boolean =>
    kept?.first.has(row.name) === true &&
    (!kept.unread.has(row.name) || isUnread(row));
  const fresh = rows.filter((row) => !placed(row));
  if (kept !== undefined && fresh.length === 0) {
    return kept;
  }
  const now = new Set(sort === "name" ? [] : rowsUnder(rows, sort));
  return {
    chosen,
    first: new Map([
      ...(kept?.first ?? []),
      ...fresh.map(
        (row) =>
          [
            row.name,
            now.has(row) || (sort === "attention" && asks(row)),
          ] as const
      ),
    ]),
    unread: new Set(rows.flatMap((row) => (isUnread(row) ? [row.name] : []))),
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
