import type { DatabaseSync } from "node:sqlite";

import { totalsSchema } from "./history-totals.ts";

const measures = [
  "known",
  "input",
  "output",
  "cache_read",
  "cache_write",
  "reasoning",
  "total",
] as const;
export const quantities = [
  "requests",
  "failed",
  "limited",
  ...measures,
  "uncached",
] as const;
export const uncached = (row: string) =>
  `max(${row}input - ${row}cache_read - ${row}cache_write, 0)`;
const measureColumns = measures
  .map((key) => `${key} INTEGER NOT NULL`)
  .join(", ");
const eventTotals = (row: "old" | "new") =>
  `${row}.source, ${row}.day, ${row}.lab, ${row}.model, ${row}.account, 1, ${row}.failed,
    ${row}.status IS 429, ${measures.map((key) => `${row}.${key}`).join(", ")}, ${uncached(`${row}.`)}`;
const addDay = `
  INSERT INTO days VALUES (${eventTotals("new")})
  ON CONFLICT DO UPDATE SET ${quantities.map((key) => `${key} = ${key} + excluded.${key}`).join(", ")};
`;
const oldDay =
  "(source, day, lab, model, account) = (old.source, old.day, old.lab, old.model, old.account)";
const removeDay = `
  UPDATE days SET requests = requests - 1, failed = failed - old.failed, limited = limited - (old.status IS 429),
    ${measures.map((key) => `${key} = ${key} - old.${key}`).join(", ")},
    uncached = uncached - ${uncached("old.")}
  WHERE ${oldDay};
  DELETE FROM days WHERE ${oldDay} AND requests = 0;
`;
const totalsColumns = quantities
  .map((key) => `${key} INTEGER NOT NULL`)
  .join(", ");

export const rollUpDays = (where: "" | "WHERE source = ?") => `
  INSERT INTO days
  SELECT source, day, lab, model, account, count(*), sum(failed), sum(status IS 429),
    sum(known), sum(input), sum(output), sum(cache_read), sum(cache_write), sum(reasoning),
    sum(total), sum(${uncached("")})
  FROM events ${where}
  GROUP BY source, day, lab, model, account
`;

/**
 * How long a history connection waits for another one's lock before it fails. The reader needs it
 * as much as the writer: readers opened at once on a file whose WAL must be recovered would
 * otherwise fail with SQLITE_BUSY_RECOVERY while the first of them recovers it.
 */
export const busyTimeoutMs = 5000;

/** A read-only connection to an existing history file, waiting on locks as the writer does. */
export const openReader = (Database: typeof DatabaseSync, path: string) =>
  new Database(path, { readOnly: true, timeout: busyTimeoutMs });

// The history schema starts here. The importer hashes private identifiers before the first insert.
export const init = `
  PRAGMA busy_timeout = ${busyTimeoutMs};
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS progress (
    source TEXT PRIMARY KEY, started INTEGER, covered_to INTEGER, synced INTEGER,
    attempted INTEGER, error TEXT,
    range_from INTEGER, range_to INTEGER, before_ms INTEGER, before_id INTEGER
  ) STRICT;

  CREATE TABLE IF NOT EXISTS events (
    source TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
    day TEXT NOT NULL, hour INTEGER NOT NULL, lab TEXT NOT NULL, model TEXT NOT NULL,
    account TEXT NOT NULL, failed INTEGER NOT NULL, status INTEGER, ${measureColumns},
    PRIMARY KEY (source, id)
  ) STRICT, WITHOUT ROWID;

  CREATE INDEX IF NOT EXISTS events_time ON events(source, at);

  CREATE TABLE IF NOT EXISTS gateway_openings (
    source TEXT NOT NULL, id TEXT NOT NULL, opened INTEGER NOT NULL, finished INTEGER NOT NULL,
    PRIMARY KEY (source, id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS gateway_opened ON gateway_openings(source, opened);
  CREATE INDEX IF NOT EXISTS gateway_finished ON gateway_openings(finished);
  CREATE TRIGGER IF NOT EXISTS forget_opening AFTER DELETE ON events
  WHEN old.id GLOB 'gateway-ws:*' BEGIN
    DELETE FROM gateway_openings WHERE source = old.source AND id = old.id;
  END;

  CREATE TABLE IF NOT EXISTS days (
    source TEXT NOT NULL, day TEXT NOT NULL, lab TEXT NOT NULL, model TEXT NOT NULL,
    account TEXT NOT NULL, ${totalsColumns},
    PRIMARY KEY (source, day, lab, model, account)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS hours (
    source TEXT NOT NULL, hour INTEGER NOT NULL, lab TEXT NOT NULL,
    requests INTEGER NOT NULL, known INTEGER NOT NULL, total INTEGER NOT NULL,
    PRIMARY KEY (source, hour, lab)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS history_reconcile (
    source TEXT PRIMARY KEY, checked INTEGER, day TEXT, through TEXT,
    before_ms INTEGER, before_id INTEGER, claim TEXT, claim_until INTEGER
  ) STRICT;

  CREATE TABLE IF NOT EXISTS history_key (check_value TEXT PRIMARY KEY) STRICT;

  CREATE TABLE IF NOT EXISTS history_zone (
    source TEXT PRIMARY KEY, time_zone TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS history_zone_rebuild (
    source TEXT PRIMARY KEY, time_zone TEXT NOT NULL, after_id TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS prices (
    catalog TEXT PRIMARY KEY, attempted INTEGER NOT NULL, data TEXT
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS roll_up_event AFTER INSERT ON events BEGIN
    ${addDay}

    INSERT INTO hours VALUES (new.source, new.hour, new.lab, 1, new.known, new.total)
    ON CONFLICT DO UPDATE SET requests = requests + 1, known = known + new.known, total = total + new.total;
  END;

  CREATE TRIGGER IF NOT EXISTS move_event_day AFTER UPDATE OF day ON events
  WHEN old.day <> new.day BEGIN
    ${removeDay}
    ${addDay}
  END;

  CREATE TRIGGER IF NOT EXISTS remove_event AFTER DELETE ON events BEGIN
    ${removeDay}
    UPDATE hours SET requests = requests - 1, known = known - old.known, total = total - old.total
    WHERE (source, hour, lab) = (old.source, old.hour, old.lab);
    DELETE FROM hours WHERE (source, hour, lab) = (old.source, old.hour, old.lab) AND requests = 0;
  END;
`;

// Additions to version 2. Neither the event columns nor the old triggers change.
export const gatewaySchema = `
  DROP INDEX IF EXISTS events_account_time;
  CREATE INDEX IF NOT EXISTS days_account_day ON days(account, day, lab);
  ${totalsSchema}
  CREATE TABLE IF NOT EXISTS gateway_coverage (
    source TEXT NOT NULL, run TEXT NOT NULL, since INTEGER NOT NULL, through INTEGER NOT NULL,
    PRIMARY KEY (source, run)
  ) STRICT, WITHOUT ROWID;

  CREATE TRIGGER IF NOT EXISTS move_event_account AFTER UPDATE OF account ON events
  WHEN old.account <> new.account AND old.day = new.day BEGIN
    ${removeDay}
    ${addDay}
  END;
`;
