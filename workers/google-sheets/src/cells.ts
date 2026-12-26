// Keeping a read under the cell cap: whole rows (or columns, read column by column) are kept
// while they fit, and the A1 range of what was left out is worked out from the range Google says
// the values cover, so a caller can read on from there.
import { exact, line } from "person-approval/line";
import type { Said } from "person-approval/line";

/** One cell's value as Google answers it: text, a number or a boolean. */
export type Cell = string | number | boolean;

export interface Capped<A = Cell> {
  /** The lines kept, whole. */
  readonly kept: readonly (readonly A[])[];
  /** Cells in the lines kept. */
  readonly cells: number;
  /** Cells in every line, kept or not. */
  readonly total: number;
  readonly truncated: boolean;
}

/**
 * Whole lines while they fit in `budget` cells. With `keepOne`, the first line is kept even when
 * it alone is over: an answer that holds nothing would leave the caller reading the same range
 * again forever.
 */
export const cap = <A = Cell>(
  lines: readonly (readonly A[])[],
  budget: number,
  keepOne: boolean
): Capped<A> => {
  const total = lines.reduce((sum, each) => sum + each.length, 0);
  let cells = 0;
  let count = 0;
  for (const each of lines) {
    const fits = cells + each.length <= budget;
    if (!fits && !(keepOne && count === 0)) {
      break;
    }
    cells += each.length;
    count += 1;
  }
  return {
    cells,
    kept: lines.slice(0, count),
    total,
    truncated: count < lines.length,
  };
};

const CELLS =
  /^(?<fromColumn>[A-Z]+)(?<fromRow>\d+):(?<toColumn>[A-Z]+)(?<toRow>\d+)$/u;

/** A column's number from its letters: A is 1, Z 26, AA 27. */
export const columnNumber = (letters: string): number => {
  let number = 0;
  for (let index = 0; index < letters.length; index += 1) {
    number = number * 26 + (letters.codePointAt(index) ?? 64) - 64;
  }
  return number;
};

/** A column's letters from its number: 1 is A, 27 AA. */
export const columnLetters = (number: number): string => {
  let letters = "";
  for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCodePoint(65 + ((rest - 1) % 26)) + letters;
  }
  return letters;
};

/**
 * The A1 range of what follows the first `kept` lines of `range`, such as Sheet1!A101:D1000
 * after 100 rows of Sheet1!A1:D1000, and all of `range` when nothing was kept. Null when
 * nothing follows, or `range` is not a sheet-and-box range like Google's answers spell them.
 */
export const restOf = (
  range: string,
  dimension: "ROWS" | "COLUMNS",
  kept: number
): string | null => {
  if (kept === 0) {
    return range;
  }
  const bang = range.lastIndexOf("!");
  const sheet = bang === -1 ? "" : range.slice(0, bang + 1);
  const box = CELLS.exec(range.slice(bang + 1))?.groups;
  if (box === undefined) {
    return null;
  }
  const { fromColumn = "", fromRow = "", toColumn = "", toRow = "" } = box;
  if (dimension === "ROWS") {
    const next = Number(fromRow) + kept;
    return next > Number(toRow)
      ? null
      : `${sheet}${fromColumn}${next}:${toColumn}${toRow}`;
  }
  const next = columnNumber(fromColumn) + kept;
  return next > columnNumber(toColumn)
    ? null
    : `${sheet}${columnLetters(next)}${fromRow}:${toColumn}${toRow}`;
};

/** Rows and columns of a tab by number, from 0, the end left out, as a person reads them: A1:B5. */
export const cellsOf = (range: {
  readonly end_column_index?: number;
  readonly end_row_index?: number;
  readonly start_column_index?: number;
  readonly start_row_index?: number;
}): Said => {
  const {
    end_column_index: right,
    end_row_index: bottom,
    start_column_index: left = 0,
    start_row_index: top = 0,
  } = range;
  if (right === undefined && bottom === undefined && left + top === 0) {
    return line`all`;
  }
  const rows =
    top === 0 && bottom === undefined
      ? line`every row`
      : line`rows ${top + 1} to ${bottom ?? line`the last`}`;
  if (right === undefined) {
    return left === 0
      ? rows
      : line`${rows} from column ${exact(columnLetters(left + 1))} on`;
  }
  const first = columnLetters(left + 1);
  const last = columnLetters(right);
  if (bottom === undefined) {
    return top === 0
      ? line`columns ${exact(`${first}:${last}`)}`
      : line`columns ${exact(`${first}:${last}`)} from row ${top + 1} on`;
  }
  return exact(`${first}${top + 1}:${last}${bottom}`);
};
