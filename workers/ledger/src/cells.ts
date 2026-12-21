import { accumulate, empty } from "./aggregate.ts";
import type { Priced, Summary } from "./aggregate.ts";

export interface Cell {
  readonly team: string;
  readonly provider: string;
  readonly model: string;
  readonly summary: Summary;
  // Input plus output for attempts with both known. Input already includes
  // cached tokens. Only cells written before this field existed omit it.
  readonly measuredTokens?: number;
}

export const compact = (rows: readonly Priced[]) => {
  const cells = new Map<string, Cell & { measuredTokens: number }>();
  for (const row of rows) {
    const { team, provider, model, input, output } = row.turn;
    const key = JSON.stringify([team, provider, model]);
    const cell = cells.get(key) ?? {
      team,
      provider,
      model,
      measuredTokens: 0,
      summary: empty(),
    };
    if (input !== null && output !== null) {
      cell.measuredTokens += input + output;
    }
    accumulate(cell.summary, row);
    cells.set(key, cell);
  }
  return [...cells.values()];
};
