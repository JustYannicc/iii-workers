// What there is to search by: the fields the stored events have and their most common values.
// Read from counts the recorder keeps as it writes, so it costs the same however much is stored.
import type { DatabaseSync } from "node:sqlite";

import { likeAnywhere } from "./db.ts";

export interface FieldOverview {
  readonly field: string;
  readonly stored: number;
  readonly kind: "text" | "number" | "mixed";
  readonly manyValues: boolean;
  readonly example?: string | number;
  readonly values?: readonly {
    readonly value: string | number;
    readonly events: number;
  }[];
}

const numberOf = (value: unknown): number =>
  typeof value === "number" ? value : 0;

const scalar = (value: unknown): string | number | undefined =>
  typeof value === "string" || typeof value === "number" ? value : undefined;

const kindOf = (stored: number, numbers: number): FieldOverview["kind"] => {
  if (numbers === 0) {
    return "text";
  }
  return numbers >= stored ? "number" : "mixed";
};

/**
 * The fields whose name contains `matching`, the most used first, each with up to `values` of its
 * most common values, and whether more fields matched than `limit`.
 */
export const overviewOf = (
  db: DatabaseSync,
  options: {
    readonly matching: string;
    readonly limit: number;
    readonly values: number;
  }
): { readonly fields: readonly FieldOverview[]; readonly more: boolean } => {
  const rows = db
    .prepare(
      String.raw`SELECT id, path, facts, numbers, many, sample FROM fields WHERE path LIKE ? ESCAPE '\' ORDER BY facts DESC, path LIMIT ?`
    )
    .all(likeAnywhere(options.matching), options.limit + 1);
  const top = db.prepare(
    "SELECT value, events FROM tops WHERE field = ? ORDER BY events DESC, value LIMIT ?"
  );
  const fields = rows.slice(0, options.limit).map((row): FieldOverview => {
    const manyValues = row.many === 1;
    const values = manyValues
      ? []
      : top.all(numberOf(row.id), options.values).flatMap((entry) => {
          const value = scalar(entry.value);
          return value === undefined
            ? []
            : [{ events: numberOf(entry.events), value }];
        });
    const example = scalar(row.sample) ?? values[0]?.value;
    return {
      field: String(row.path),
      kind: kindOf(numberOf(row.facts), numberOf(row.numbers)),
      manyValues,
      stored: numberOf(row.facts),
      ...(example === undefined ? {} : { example }),
      ...(manyValues || options.values === 0 ? {} : { values }),
    };
  });
  return { fields, more: rows.length > options.limit };
};
