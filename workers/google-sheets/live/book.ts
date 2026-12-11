// The fake's spreadsheets, in memory per account: tabs of cells, named ranges and developer
// metadata, and the ways a request picks cells in them (an A1 range, a grid range, a metadata
// lookup), read and written as Google does.
import { columnLetters, columnNumber } from "../src/cells.ts";
import type { Cell } from "../src/cells.ts";

export interface Tab {
  sheetId: number;
  title: string;
  rows: number;
  columns: number;
  /** "" is an empty cell. */
  readonly cells: Cell[][];
}
export interface Metadata {
  readonly metadataId: number;
  readonly metadataKey: string;
  readonly metadataValue?: string;
  readonly visibility: string;
  /** The tab it is on, with the row or column, or none for the spreadsheet. */
  readonly sheetId?: number;
  readonly dimension?: "ROWS" | "COLUMNS";
  readonly index?: number;
}
export interface Book {
  readonly title: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly tabs: Tab[];
  readonly named: Readonly<Record<string, { sheetId: number; box: string }>>;
  readonly metadata: Metadata[];
}

export const ROWS = 1000;
export const COLUMNS = 26;

export const tab = (
  sheetId: number,
  title: string,
  cells: Cell[][] = []
): Tab => ({
  cells,
  columns: COLUMNS,
  rows: ROWS,
  sheetId,
  title,
});

export const book = (
  title: string,
  tabs: [string, Cell[][]][],
  metadata: Metadata[] = []
): Book => ({
  locale: "en_US",
  metadata,
  named: { Totals: { box: "A1:B3", sheetId: 0 } },
  tabs: tabs.map(([name, cells], index) =>
    tab(index === 0 ? 0 : 100 + index, name, cells)
  ),
  timeZone: "America/Chicago",
  title,
});

export const quote = (title: string) =>
  /^[A-Za-z0-9_]+$/u.test(title) ? title : `'${title.replaceAll("'", "''")}'`;

/** A box of one tab, 0-based and inclusive. */
export interface Box {
  readonly tab: Tab;
  readonly r1: number;
  readonly c1: number;
  readonly r2: number;
  readonly c2: number;
}

const BOX = /^(?<c1>[A-Z]*)(?<r1>\d*)(?::(?<c2>[A-Z]*)(?<r2>\d*))?$/u;

const tabOf = (sheet: Book, range: string) => {
  const bang = range.lastIndexOf("!");
  if (bang === -1) {
    const whole = sheet.tabs.find((each) => each.title === range);
    return whole === undefined
      ? { box: range, tab: sheet.tabs[0] }
      : { box: "", tab: whole };
  }
  const name = range.slice(0, bang);
  const title = name.startsWith("'")
    ? name.slice(1, -1).replaceAll("''", "'")
    : name;
  return {
    box: range.slice(bang + 1),
    tab: sheet.tabs.find((each) => each.title === title),
  };
};

const at = (letters: string | undefined, digits: string | undefined) => ({
  column:
    letters === undefined || letters === ""
      ? undefined
      : columnNumber(letters) - 1,
  row: digits === undefined || digits === "" ? undefined : Number(digits) - 1,
});

const whole = (found: Tab): Box => ({
  c1: 0,
  c2: found.columns - 1,
  r1: 0,
  r2: found.rows - 1,
  tab: found,
});

/** An A1 range as Sheets reads it, or undefined when it cannot. */
export const resolve = (sheet: Book, range: string): Box | undefined => {
  const named = sheet.named[range];
  const namedTab = sheet.tabs.find((each) => each.sheetId === named?.sheetId);
  if (named !== undefined && namedTab !== undefined) {
    return resolve(sheet, `${quote(namedTab.title)}!${named.box}`);
  }
  const { box, tab: found } = tabOf(sheet, range);
  const parts = BOX.exec(box)?.groups;
  if (found === undefined || parts === undefined) {
    return undefined;
  }
  const from = at(parts.c1, parts.r1);
  const single = parts.c2 === undefined && parts.r2 === undefined;
  const to = single ? from : at(parts.c2, parts.r2);
  return {
    c1: from.column ?? 0,
    c2: to.column ?? found.columns - 1,
    r1: from.row ?? 0,
    r2: to.row ?? found.rows - 1,
    tab: found,
  };
};

export interface GoogleFilter {
  readonly a1Range?: string;
  readonly gridRange?: {
    readonly sheetId?: number;
    readonly startRowIndex?: number;
    readonly endRowIndex?: number;
    readonly startColumnIndex?: number;
    readonly endColumnIndex?: number;
  };
  readonly developerMetadataLookup?: {
    readonly metadataId?: number;
    readonly metadataKey?: string;
    readonly metadataValue?: string;
  };
}

/** The metadata a lookup matches: every field given must match. */
export const lookup = (
  sheet: Book,
  given: NonNullable<GoogleFilter["developerMetadataLookup"]>
) =>
  sheet.metadata.filter(
    (each) =>
      (given.metadataId === undefined ||
        each.metadataId === given.metadataId) &&
      (given.metadataKey === undefined ||
        each.metadataKey === given.metadataKey) &&
      (given.metadataValue === undefined ||
        each.metadataValue === given.metadataValue)
  );

const boxOfMetadata = (sheet: Book, entry: Metadata): Box | undefined => {
  const found = sheet.tabs.find((each) => each.sheetId === entry.sheetId);
  if (found === undefined) {
    return undefined;
  }
  const all = whole(found);
  const index = entry.index ?? 0;
  if (entry.dimension === "ROWS") {
    return { ...all, r1: index, r2: index };
  }
  return entry.dimension === "COLUMNS" ? { ...all, c1: index, c2: index } : all;
};

/** The boxes a data filter selects, or undefined for one Google could not read. */
export const select = (
  sheet: Book,
  filter: GoogleFilter
): Box[] | undefined => {
  if (filter.a1Range !== undefined) {
    const found = resolve(sheet, filter.a1Range);
    return found === undefined ? undefined : [found];
  }
  if (filter.gridRange !== undefined) {
    const grid = filter.gridRange;
    const found = sheet.tabs.find(
      (each) => each.sheetId === (grid.sheetId ?? 0)
    );
    return found === undefined
      ? undefined
      : [
          {
            c1: grid.startColumnIndex ?? 0,
            c2: (grid.endColumnIndex ?? found.columns) - 1,
            r1: grid.startRowIndex ?? 0,
            r2: (grid.endRowIndex ?? found.rows) - 1,
            tab: found,
          },
        ];
  }
  if (filter.developerMetadataLookup !== undefined) {
    return lookup(sheet, filter.developerMetadataLookup).flatMap((entry) => {
      const found = boxOfMetadata(sheet, entry);
      return found === undefined ? [] : [found];
    });
  }
  return undefined;
};

export const a1 = (box: Box) =>
  `${quote(box.tab.title)}!${columnLetters(box.c1 + 1)}${box.r1 + 1}:${columnLetters(box.c2 + 1)}${box.r2 + 1}`;

/** Without the empty items at the end. */
const trimEnd = <A>(items: readonly A[], empty: (item: A) => boolean) => {
  let end = items.length;
  while (end > 0 && items.slice(end - 1, end).every(empty)) {
    end -= 1;
  }
  return items.slice(0, end);
};

/** As the sheet shows it: Google writes booleans TRUE and FALSE. */
export const shown = (cell: Cell) =>
  typeof cell === "boolean" ? String(cell).toUpperCase() : String(cell);

/** A box's cells, rows first, without trailing empty rows and cells. */
export const cellsOf = (box: Box, render = "FORMATTED_VALUE"): Cell[][] => {
  const rows: Cell[][] = [];
  for (let row = box.r1; row <= box.r2; row += 1) {
    const cells = box.tab.cells[row]?.slice(box.c1, box.c2 + 1) ?? [];
    rows.push(
      trimEnd(
        cells.map((cell) =>
          render === "FORMATTED_VALUE" ? shown(cell) : cell
        ),
        (cell) => cell === ""
      )
    );
  }
  return trimEnd(rows, (row) => row.length === 0);
};

export const valueRange = (box: Box, dimension: string, render: string) => {
  const rows = cellsOf(box, render);
  const width = Math.max(0, ...rows.map((row) => row.length));
  const values =
    dimension === "COLUMNS"
      ? Array.from({ length: width }, (_, column) =>
          rows.map((row) => row[column] ?? "")
        )
      : rows;
  return {
    majorDimension: dimension,
    range: a1(box),
    ...(values.length === 0 ? {} : { values }),
  };
};

export type Written = readonly (readonly (Cell | null)[])[];

const asRows = (values: Written, dimension: string): Written =>
  dimension === "COLUMNS"
    ? Array.from(
        { length: Math.max(0, ...values.map((each) => each.length)) },
        (_, row) => values.map((column) => column[row] ?? null)
      )
    : values;

export const write = (box: Box, values: Written, dimension: string) => {
  const rows = asRows(values, dimension);
  let cells = 0;
  for (const [row, line] of rows.entries()) {
    const stored = box.tab.cells[box.r1 + row] ?? [];
    box.tab.cells[box.r1 + row] = stored;
    for (const [column, cell] of line.entries()) {
      if (cell !== null) {
        while (stored.length < box.c1 + column) {
          stored.push("");
        }
        stored[box.c1 + column] = cell;
        cells += 1;
      }
    }
  }
  const width = Math.max(0, ...rows.map((row) => row.length));
  return {
    updatedCells: cells,
    updatedColumns: width,
    updatedRange: a1({
      ...box,
      c2: box.c1 + Math.max(width, 1) - 1,
      r2: box.r1 + Math.max(rows.length, 1) - 1,
    }),
    updatedRows: rows.length,
  };
};

export const clear = (box: Box) => {
  for (const line of box.tab.cells.slice(box.r1, box.r2 + 1)) {
    const end = Math.min(box.c2 + 1, line.length);
    for (let column = box.c1; column < end; column += 1) {
      line[column] = "";
    }
  }
  return a1(box);
};
