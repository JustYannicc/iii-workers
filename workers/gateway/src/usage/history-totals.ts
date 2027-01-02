import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

const kind = (row: "" | "new." | "old.") =>
  `CASE WHEN ${row}id GLOB 'gateway-*' THEN 'gateway' ELSE 'import' END`;
const unattributed = (row: "" | "new." | "old.") =>
  `(${row}id GLOB 'gateway-ws:*' AND ${row}account = '' AND ${row}lab = 'codex')`;

const addMonth = `
  INSERT INTO gateway_months VALUES (new.source, substr(new.day, 1, 7), 1)
  ON CONFLICT DO UPDATE SET rows = rows + 1;
`;
const removeMonth = `
  UPDATE gateway_months SET rows = rows - 1
    WHERE source = old.source AND month = substr(old.day, 1, 7);
  DELETE FROM gateway_months WHERE source = old.source AND month = substr(old.day, 1, 7) AND rows = 0;
`;

// The previous worker can still import and prune this file. Keep these totals
// with the event, including when that worker is the one changing it.
// Pruning takes the oldest rows first. Only seek the next import if one remains,
// starting where the previous one was, even if imports resume after a long gap.
export const totalsSchema = `
  CREATE TABLE gateway_totals (
    source TEXT NOT NULL, kind TEXT NOT NULL, rows INTEGER NOT NULL,
    first_import INTEGER, latest INTEGER, unattributed INTEGER NOT NULL,
    PRIMARY KEY (source, kind)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE gateway_months (
    source TEXT NOT NULL, month TEXT NOT NULL, rows INTEGER NOT NULL,
    PRIMARY KEY (source, month)
  ) STRICT, WITHOUT ROWID;

  INSERT INTO gateway_totals
    SELECT source, ${kind("")}, count(*),
      CASE WHEN id NOT GLOB 'gateway-*' THEN min(at) END, max(at), sum(${unattributed("")})
    FROM events GROUP BY 1, 2;
  INSERT INTO gateway_months
    SELECT source, substr(day, 1, 7), sum(requests) FROM days GROUP BY 1, 2;

  CREATE TRIGGER gateway_added AFTER INSERT ON events BEGIN
    INSERT INTO gateway_totals VALUES (new.source, ${kind("new.")}, 1,
      CASE WHEN new.id NOT GLOB 'gateway-*' THEN new.at END, new.at, ${unattributed("new.")})
    ON CONFLICT DO UPDATE SET rows = rows + 1,
      first_import = coalesce(min(first_import, excluded.first_import), excluded.first_import),
      latest = max(coalesce(latest, new.at), new.at),
      unattributed = unattributed + excluded.unattributed;
    ${addMonth}
  END;

  CREATE TRIGGER gateway_removed AFTER DELETE ON events BEGIN
    UPDATE gateway_totals SET rows = rows - 1,
      latest = CASE WHEN rows > 1 THEN latest END,
      first_import = CASE
        WHEN rows = 1 THEN NULL
        WHEN first_import = old.at THEN (
          SELECT at FROM events INDEXED BY events_time
          WHERE source = old.source AND at >= old.at AND id NOT GLOB 'gateway-*'
          ORDER BY at LIMIT 1
        )
        ELSE first_import END,
      unattributed = unattributed - ${unattributed("old.")}
    WHERE source = old.source AND kind = ${kind("old.")};
    ${removeMonth}
  END;

  CREATE TRIGGER gateway_account AFTER UPDATE OF account ON events
  WHEN old.account <> new.account AND new.id GLOB 'gateway-ws:*' AND new.lab = 'codex' BEGIN
    UPDATE gateway_totals SET unattributed = unattributed + (new.account = '') - (old.account = '')
      WHERE source = new.source AND kind = 'gateway';
  END;

  CREATE TRIGGER gateway_month AFTER UPDATE OF day ON events
  WHEN substr(old.day, 1, 7) <> substr(new.day, 1, 7) BEGIN
    ${removeMonth}
    ${addMonth}
  END;
`;

export const hasTotals = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'gateway_totals'"
    )
    .get() !== undefined;

export const firstImport = (db: DatabaseSync, source: string) =>
  db
    .prepare(
      "SELECT first_import FROM gateway_totals WHERE source = ? AND kind = 'import'"
    )
    .get(source)?.first_import ?? null;

const time = Schema.NullOr(Schema.Int);
const decodeTotals = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["gateway", "import"]),
      rows: Schema.Int,
      first_import: time,
      latest: time,
      unattributed: Schema.Int,
    })
  )
);
const decodeMonths = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ month: Schema.String, rows: Schema.Int }))
);

/** A read-only view of an old import file needs no migration. */
const beforeTotals = (db: DatabaseSync, source: string) => {
  const months = decodeMonths(
    db
      .prepare(`
    SELECT substr(day, 1, 7) AS month, sum(requests) AS rows FROM days WHERE source = ? GROUP BY month ORDER BY month
  `)
      .all(source)
  );
  const rows = months.reduce((count, month) => count + month.rows, 0);
  const totals = decodeTotals(
    db
      .prepare(`
    SELECT 'import' AS kind, ? AS rows, 0 AS unattributed,
      (SELECT min(at) FROM events WHERE source = ?) AS first_import,
      (SELECT max(at) FROM events WHERE source = ?) AS latest
  `)
      .all(rows, source, source)
  );
  return { totals, months };
};

export const readTotals = (db: DatabaseSync, source: string) => {
  if (!hasTotals(db)) {
    return beforeTotals(db, source);
  }
  return {
    totals: decodeTotals(
      db.prepare("SELECT * FROM gateway_totals WHERE source = ?").all(source)
    ),
    months: decodeMonths(
      db
        .prepare(
          "SELECT month, rows FROM gateway_months WHERE source = ? ORDER BY month"
        )
        .all(source)
    ),
  };
};
