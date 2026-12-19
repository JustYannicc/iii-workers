import { Option, Schema } from "effect";

import type { Range } from "./calendar.ts";
import { quarter, Seal, Turn } from "./contracts.ts";
import type { Interval } from "./queries.ts";

export interface SealedInterval extends Interval {
  readonly bucket: number;
  readonly digest: string | null;
}

const readSeal = Schema.decodeUnknownOption(Seal, {
  onExcessProperty: "error",
});
const validCells = Schema.is(
  Schema.Array(
    Schema.Struct({
      team: Turn.fields.team,
      provider: Turn.fields.provider,
      model: Turn.fields.model,
    })
  )
);

const usage = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const successful = Schema.is(
  Schema.Struct({
    requests: Schema.Int.check(Schema.isGreaterThan(0)),
    attempts: Schema.Int,
    failures: Schema.Literal(0),
    throttles: Schema.Literal(0),
    blocked: Schema.Literal(0),
    input: usage,
    output: usage,
  })
);

const terminal = ({ summary }: Interval["cells"][number]) =>
  successful(summary) &&
  summary.attempts === summary.requests &&
  Number.isSafeInteger(summary.input + summary.output) &&
  summary.input + summary.output >= summary.requests;

// A rolling day can rely on a certified subset. A peak cannot borrow a
// witness from a different quarter, even within the same day or hour.
export const eligibleDay = (
  range: Range,
  rows: ReadonlyMap<number, Interval>
) => {
  let active = false;
  for (let bucket = range.from; bucket < range.to; bucket += quarter) {
    const row = rows.get(bucket);
    if (
      !row ||
      Option.isNone(readSeal(row.certificate)) ||
      row.certificate.bucket !== bucket ||
      !validCells(row.cells)
    ) {
      return false;
    }
    if (row.cells.length > 0) {
      if (
        !row.certificate.poolSafe ||
        !row.cells.every(terminal) ||
        row.cells.reduce((sum, cell) => sum + cell.summary.requests, 0) < 3
      ) {
        return false;
      }
      active = true;
    }
  }
  return active;
};

const key = ({
  team,
  provider,
  model,
}: Pick<typeof Turn.Type, "team" | "provider" | "model">) =>
  JSON.stringify([team, provider, model]);

// Every populated intersection in both weeks must qualify, including
// the hours outside the maximum. Count each intersection exactly once.
const sound = ({ certificate, cells }: SealedInterval) => {
  const teams = new Set(certificate.teams);
  const certified = new Set(certificate.cells?.map(key));
  const seen = new Set<string>();
  for (const cell of cells) {
    const id = key(cell);
    if (
      seen.has(id) ||
      certificate.segments !== true ||
      !teams.has(cell.team) ||
      !certified.has(id) ||
      cell.summary.requests < 3
    ) {
      return false;
    }
    seen.add(id);
  }
  return true;
};

export const maximum = (
  days: readonly Range[],
  rows: ReadonlyMap<number, SealedInterval>
) => {
  let peak = 0;
  let total = 0;
  for (const range of days) {
    if (!eligibleDay(range, rows)) {
      return;
    }
    let count = 0;
    for (let bucket = range.from; bucket < range.to; bucket += quarter) {
      const row = rows.get(bucket);
      if (!row || !sound(row)) {
        return;
      }
      for (const cell of row.cells) {
        count += cell.summary.requests;
        total += cell.summary.requests;
      }
      if ((bucket + quarter - range.from) % (4 * quarter) === 0) {
        peak = Math.max(peak, count);
        count = 0;
      }
    }
  }
  return Number.isSafeInteger(total) ? peak : undefined;
};
