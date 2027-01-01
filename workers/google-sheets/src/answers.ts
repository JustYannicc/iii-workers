// Shaping Google's answers about values: reads kept under the maxCells setting, writes counted.
// The wide event gets the spreadsheet's id and counts, never a cell or a range.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { cap, restOf } from "./cells.ts";
import type { Values } from "./contracts.ts";
import type {
  BatchUpdateValuesResponse,
  UpdateValuesResponse,
  ValueRange,
} from "./google.ts";
import { readPart } from "./read-part.ts";
import { settings } from "./settings.ts";

/** One range's values within `budget` cells, and how many cells it holds in all. */
export const capped = (
  answer: ValueRange,
  budget: number,
  keepOne: boolean
): { values: Values; cells: number; total: number } => {
  const dimension = answer.majorDimension ?? "ROWS";
  const { cells, kept, total, truncated } = cap(
    answer.values ?? [],
    budget,
    keepOne
  );
  return {
    cells,
    total,
    values: {
      major_dimension: dimension,
      range: answer.range,
      rest_range: truncated
        ? restOf(answer.range, dimension, kept.length)
        : null,
      rows: kept,
      truncated,
    },
  };
};

/** Ranges' values under one shared budget: the first line of the whole answer is always kept. */
export const cappedAll = Effect.fn("google-sheets.capped")(function* cappedAll<
  A,
>(
  spreadsheet: string,
  answers: readonly ValueRange[],
  assemble: (ranges: readonly Values[]) => A
) {
  const { maxCells } = yield* settings.get;
  const log = yield* EvlogLogger;
  let left = maxCells;
  let returned = 0;
  let total = 0;
  const ranges = answers.map((answer) => {
    const one = capped(answer, left, returned === 0);
    left = Math.max(0, left - one.cells);
    returned += one.cells;
    total += one.total;
    return one.values;
  });
  log.set({ ranges: ranges.length, spreadsheet_id: spreadsheet });
  return yield* readPart(
    ranges,
    total,
    (part, lines) => ({
      ...part,
      rest_range: restOf(part.range, part.major_dimension, lines),
      rows: part.rows.slice(0, lines),
      truncated: true,
    }),
    assemble
  );
});

export const updated = (
  answer: UpdateValuesResponse | undefined,
  range: string
) => ({
  cells: answer?.updatedCells ?? 0,
  columns: answer?.updatedColumns ?? 0,
  range: answer?.updatedRange ?? range,
  rows: answer?.updatedRows ?? 0,
});

export const noteWrite = Effect.fn("google-sheets.noteWrite")(
  function* noteWrite(
    spreadsheet: string,
    fields: Readonly<Record<string, unknown>>
  ) {
    const log = yield* EvlogLogger;
    log.set({ spreadsheet_id: spreadsheet, ...fields });
  }
);

/** What several writes changed; `ranges` names each range in case Google's answer leaves it out. */
export const updatedAll = (
  answer: typeof BatchUpdateValuesResponse.Type,
  ranges: readonly string[]
) => ({
  cells: answer.totalUpdatedCells ?? 0,
  columns: answer.totalUpdatedColumns ?? 0,
  ranges: (answer.responses ?? []).map((each, index) =>
    updated(each, ranges[index] ?? "")
  ),
  rows: answer.totalUpdatedRows ?? 0,
  tabs: answer.totalUpdatedSheets ?? 0,
});
