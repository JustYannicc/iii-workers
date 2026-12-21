export interface WindowDelta {
  readonly undated?: boolean;
  readonly pooled?: boolean;
  readonly fixed: boolean;
  readonly modelScope: readonly string[];
  readonly provider: string;
  readonly key: string;
  readonly bucket: string;
  readonly unit: string;
  readonly account: string;
  readonly shared: boolean;
  readonly from: number;
  readonly to: number;
  readonly cycleEnd: number | null;
  readonly periodMs: number | null;
  readonly used: number;
  readonly limit: number | null;
}

// Keep every debit in observation order, including both sides of a
// refill. Only the three varying numbers need new storage each time
// the same counter debits again within its cycle.
const blockSize = 4096;
const block = () => ({
  terms: new Array<WindowDelta>(),
  values: new Float64Array(blockSize * 3),
  start: Infinity,
  end: -Infinity,
});
const sameTerms = (a: WindowDelta, b: WindowDelta) =>
  a.bucket === b.bucket &&
  a.unit === b.unit &&
  a.account === b.account &&
  a.provider === b.provider &&
  a.shared === b.shared &&
  a.fixed === b.fixed &&
  a.cycleEnd === b.cycleEnd &&
  a.periodMs === b.periodMs &&
  a.limit === b.limit &&
  a.pooled === b.pooled &&
  a.undated === b.undated &&
  (a.modelScope === b.modelScope ||
    (a.modelScope.length === b.modelScope.length &&
      a.modelScope.every((m, i) => m === b.modelScope[i])));

export const deltaHistory = (retain: boolean) => {
  const blocks: ReturnType<typeof block>[] = [];
  const latest = new Map<string, WindowDelta>();
  const openings: WindowDelta[] = [];
  const append = (rows: readonly WindowDelta[]) => {
    if (!retain) {
      return;
    }
    for (const row of rows) {
      let chunk = blocks.at(-1);
      if (!chunk || chunk.terms.length === blockSize) {
        chunk = block();
        blocks.push(chunk);
      }
      const prior = latest.get(row.key);
      const terms = prior && sameTerms(prior, row) ? prior : row;
      if (terms === row) {
        latest.set(row.key, row);
      }
      const index = chunk.terms.length * 3;
      chunk.terms.push(terms);
      chunk.values[index] = row.from;
      chunk.values[index + 1] = row.to;
      chunk.values[index + 2] = row.used;
      chunk.start = Math.min(chunk.start, row.from);
      chunk.end = Math.max(chunk.end, row.to);
    }
  };
  // A debit across a week boundary belongs to both ranges. Preserve
  // the entire interval for the exact overlap calculation in each one.
  // Offline replay excludes observations at its forecast origin.
  const within = (
    range: { readonly from: number; readonly to: number },
    cutoff: number
  ) => {
    const debits = function* debits() {
      for (const chunk of blocks) {
        if (chunk.end < range.from || chunk.start >= range.to) {
          continue;
        }
        let i = 0;
        for (const terms of chunk.terms) {
          const from = chunk.values[i];
          const to = chunk.values[i + 1];
          const used = chunk.values[i + 2];
          i += 3;
          if (from === undefined || to === undefined || used === undefined) {
            throw new RangeError("Incomplete debit");
          }
          if (from < range.to && to >= range.from && to < cutoff) {
            yield { ...terms, from, to, used };
          }
        }
      }
    };
    if (!openings.length) {
      return { [Symbol.iterator]: debits };
    }
    const result = [...debits()];
    for (const row of openings) {
      if (row.from < range.to && row.to >= range.from && row.to < cutoff) {
        result.push(row);
      }
    }
    return result.toSorted((a, b) => a.to - b.to);
  };
  return { append, openings, within };
};
