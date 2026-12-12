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

// The history schema starts here. The importer hashes private identifiers before the first insert.
export const init = `
  PRAGMA busy_timeout = 5000;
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

  CREATE TABLE IF NOT EXISTS history_zone (
    source TEXT PRIMARY KEY, time_zone TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS prices (
    catalog TEXT PRIMARY KEY, attempted INTEGER NOT NULL, data TEXT
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS roll_up_event AFTER INSERT ON events BEGIN
    INSERT INTO days VALUES (
      new.source, new.day, new.lab, new.model, new.account, 1, new.failed,
      CASE WHEN new.status = 429 THEN 1 ELSE 0 END, ${measures.map((key) => `new.${key}`).join(", ")}, ${uncached("new.")}
    )
    ON CONFLICT DO UPDATE SET ${quantities.map((key) => `${key} = ${key} + excluded.${key}`).join(", ")};

    INSERT INTO hours VALUES (new.source, new.hour, new.lab, 1, new.known, new.total)
    ON CONFLICT DO UPDATE SET requests = requests + 1, known = known + new.known, total = total + new.total;
  END;
`;
