// The history's totals per UTC day, provider and model, for iii's Usage page. The `days` table groups
// by the person's own time zone, and adding up the requests of a year takes many seconds. SQLite
// keeps this table itself as requests come and go, whichever process writes them.
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { present } from "../fields.ts";
import { validUsageDay } from "./calendar.ts";
import { PRIVATE_HISTORY_NAME_PREFIX } from "./history-ids.ts";
import { covers, DAY_MS } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { uncached } from "./history-schema.ts";
import { historyFailure } from "./manager-history.ts";
import type { Prices } from "./prices.ts";
import type { UsageSource } from "./source-contract.ts";

const TABLE = "utc_days";
const sums = [
  "requests",
  "failed",
  "known",
  "input",
  "cache_read",
  "cache_write",
  "output",
  "odd",
] as const;
const key = ["source", "day", "lab", "model"] as const;

/**
 * One request's share of each sum. `input` is without the cache. An old request whose provider
 * states its input without the cache has less input than cache: its input comes out too low, so its
 * day is not complete (`odd`).
 */
const shareOf = (row: "" | "new." | "old.") => ({
  requests: "1",
  failed: `${row}failed`,
  known: `${row}known`,
  input: uncached(row),
  cache_read: `${row}cache_read`,
  cache_write: `${row}cache_write`,
  output: `${row}output`,
  odd: `(${row}input < ${row}cache_read + ${row}cache_write)`,
});
const share = (row: "" | "new." | "old.") => {
  const of = shareOf(row);
  return sums.map((name) => of[name]).join(", ");
};
const keyOf = (row: "" | "new." | "old.") =>
  `${row}source, ${row}at / ${DAY_MS}, ${row}lab, ${row}model`;
const gone = shareOf("old.");
const goneDay = `(${key.join(", ")}) = (${keyOf("old.")})`;

const create = `
  CREATE TABLE ${TABLE} (
    source TEXT NOT NULL, day INTEGER NOT NULL, lab TEXT NOT NULL, model TEXT NOT NULL,
    ${sums.map((name) => `${name} INTEGER NOT NULL`).join(", ")},
    PRIMARY KEY (${key.join(", ")})
  ) STRICT, WITHOUT ROWID;

  CREATE TRIGGER utc_day_added AFTER INSERT ON events BEGIN
    INSERT INTO ${TABLE} VALUES (${keyOf("new.")}, ${share("new.")})
    ON CONFLICT DO UPDATE SET ${sums.map((name) => `${name} = ${name} + excluded.${name}`).join(", ")};
  END;

  CREATE TRIGGER utc_day_removed AFTER DELETE ON events BEGIN
    UPDATE ${TABLE} SET ${sums.map((name) => `${name} = ${name} - ${gone[name]}`).join(", ")} WHERE ${goneDay};
    DELETE FROM ${TABLE} WHERE ${goneDay} AND requests = 0;
  END;

  INSERT INTO ${TABLE}
  SELECT ${keyOf("")}, ${Object.values(shareOf(""))
    .map((one) => `sum(${one})`)
    .join(", ")}
  FROM events GROUP BY 1, 2, 3, 4;
`;

const hasTable = (db: DatabaseSync) =>
  db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(TABLE) !== undefined;

/** Makes the table and fills it from the requests a file has already. All of it or nothing. */
export const addUtcDays = (db: DatabaseSync) => {
  if (hasTable(db)) {
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have made it while this one waited for the lock.
    if (!hasTable(db)) {
      db.exec(create);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

const MAX_DAYS = 366;
/** The most rows the page takes, over all days. */
const MAX_ROWS = 20_000;
const MAX_NAME_BYTES = 200;

export interface UtcDays {
  readonly first: number;
  readonly last: number;
}

/** The days asked for, as numbers since 1970. */
export const parseUtcDays = ({
  from,
  to,
}: {
  readonly from: string;
  readonly to: string;
}): UtcDays => {
  const [first, last] = [from, to].map((day) =>
    validUsageDay(day) ? Date.parse(`${day}T00:00:00Z`) / DAY_MS : -1
  );
  if (
    first === undefined ||
    last === undefined ||
    first < 0 ||
    last < first ||
    last - first >= MAX_DAYS
  ) {
    throw historyFailure(
      `Ask for a first and a last day as YYYY-MM-DD, at most ${MAX_DAYS} days.`
    );
  }
  return { first, last };
};

const count = Schema.Int;
const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      day: count,
      lab: Schema.String,
      model: Schema.String,
      requests: count,
      failed: count,
      known: count,
      input: count,
      cache_read: count,
      cache_write: count,
      output: count,
      odd: count,
    })
  )
);
type Row = ReturnType<typeof decodeRows>[number];

const UNKNOWN = "unknown";
const isWord = (name: string) => /^[\w.-]{1,200}$/u.test(name);
const isShown = (name: string) =>
  name.trim() !== "" &&
  !name.startsWith(PRIVATE_HISTORY_NAME_PREFIX) &&
  !/\p{Cc}/u.test(name) &&
  Buffer.byteLength(name) <= MAX_NAME_BYTES;

const costOf = (row: Row, prices: Prices | undefined) => {
  const price = row.known === 0 ? undefined : prices?.(row.lab, row.model);
  if (price === undefined) {
    return;
  }
  const cost =
    (row.input * price.input +
      row.output * price.output +
      row.cache_read * (price.cache_read ?? price.input) +
      row.cache_write * (price.cache_write ?? price.input)) /
    1_000_000;
  return Number.isFinite(cost) ? cost : undefined;
};

type ModelUsage = UsageSource["days"][number]["models"][number];

const nothing = {
  requests: 0,
  failed: 0,
  unpriced: 0,
  input: 0,
  cache_read: 0,
  cache_write: 0,
  output: 0,
};
type Sums = Omit<ModelUsage, "provider" | "model">;

const plus = (sum: Sums, row: Row, cost: number | undefined): Sums => ({
  requests: sum.requests + row.requests,
  failed: sum.failed + row.failed,
  // One that failed without any tokens cost nothing. One that went well without them did.
  unpriced:
    sum.unpriced +
    (cost === undefined ? row.known : 0) +
    Math.max(row.requests - row.known - row.failed, 0),
  input: sum.input + row.input,
  cache_read: sum.cache_read + row.cache_read,
  cache_write: sum.cache_write + row.cache_write,
  output: sum.output + row.output,
  ...present({
    cost_usd: cost === undefined ? sum.cost_usd : (sum.cost_usd ?? 0) + cost,
  }),
});

/** One day's rows as the page takes them: names it would refuse are one row, `unknown`. */
const modelsOf = (rows: readonly Row[], prices: Prices | undefined) => {
  const models = new Map<string, ModelUsage>();
  for (const row of rows) {
    const provider = isWord(row.lab) ? row.lab : UNKNOWN;
    const model = isShown(row.model) ? row.model : UNKNOWN;
    const at = JSON.stringify([provider, model]);
    models.set(at, {
      provider,
      model,
      ...plus(models.get(at) ?? nothing, row, costOf(row, prices)),
    });
  }
  return [...models.values()];
};

/** The days the history knows something about. One without any request is among them, one it never read is not. */
export const readUtcDays = (
  db: DatabaseSync,
  source: string,
  { first, last }: UtcDays,
  coverage: readonly Interval[],
  prices: Prices | undefined
): UsageSource["days"] => {
  if (!hasTable(db)) {
    throw historyFailure(
      "The gateway is still adding up its history by UTC day. Try again after the next sync."
    );
  }
  const byDay = new Map<number, Row[]>();
  const rows = decodeRows(
    db
      .prepare(
        `SELECT day, lab, model, ${sums.join(", ")} FROM ${TABLE}
         WHERE source = ? AND day BETWEEN ? AND ? ORDER BY day, lab, model LIMIT ?`
      )
      .all(source, first, last, MAX_ROWS + 1)
  );
  if (rows.length > MAX_ROWS) {
    throw historyFailure(
      "That is too much for one answer. Ask for fewer days."
    );
  }
  for (const row of rows) {
    byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
  }
  const days: UsageSource["days"][number][] = [];
  for (let day = first; day <= last; day += 1) {
    const from = day * DAY_MS;
    const to = from + DAY_MS;
    const used = byDay.get(day) ?? [];
    if (
      used.length > 0 ||
      coverage.some((span) => span.from < to && span.to > from)
    ) {
      days.push({
        day: new Date(from).toISOString().slice(0, 10),
        complete:
          covers(coverage, from, to) && used.every(({ odd }) => odd === 0),
        models: modelsOf(used, prices),
      });
    }
  }
  return days;
};
