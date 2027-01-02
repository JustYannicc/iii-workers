import { closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import fsPath from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema } from "effect";

import { HistoryReadFailure } from "../history-contract.ts";
import { usageDay } from "./calendar.ts";
import { protectHistoryId } from "./history-ids.ts";
import type { HistoryKey } from "./history-ids.ts";
import { migrateHistoryPrivacy } from "./history-migration.ts";
import { busyTimeoutMs, gatewaySchema, init } from "./history-schema.ts";
import { firstImport, hasTotals } from "./history-totals.ts";
import { addUtcDays } from "./history-utc-days.ts";

export interface HistoryEvent {
  readonly id: string;
  readonly at: number;
  readonly hour: number;
  readonly opened?: number | undefined;
  readonly lab: string;
  readonly model: string;
  readonly account: string;
  readonly status: number | null;
  readonly failed: boolean;
  readonly tokens: readonly [number, number, number, number, number, number];
  readonly known: number;
}

export interface Cursor {
  readonly ms: number;
  readonly id: number;
}

export interface ImportRun {
  readonly from: number;
  readonly to: number;
  readonly cursor: Cursor | null;
}

export interface ImportCheckpoint {
  readonly from: number;
  readonly to: number;
  readonly position: ImportPosition | null;
}

// With no id, ms is the last millisecond of the next slice rather than a keyset cursor.
export interface ImportPosition {
  readonly ms: number;
  readonly id: number | null;
}

export interface HistoryQuotaResult {
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  readonly rowsPruned: number;
  /** Why the file is still too large. What was pruned before that is counted all the same. */
  readonly unfinished?: string;
}

const optionalTime = Schema.NullOr(Schema.Int);
const ProgressRow = Schema.Struct({
  started: optionalTime,
  covered_to: optionalTime,
  synced: optionalTime,
  attempted: optionalTime,
  error: Schema.NullOr(Schema.String),
  range_from: optionalTime,
  range_to: optionalTime,
  before_ms: optionalTime,
  before_id: optionalTime,
});
type Progress = typeof ProgressRow.Type;
const decodeProgress = Schema.decodeUnknownSync(ProgressRow);

/** Ids made with another key match none in the file, so every request read again would count twice. */
const requireSameKey = (db: DatabaseSync, key: HistoryKey) => {
  const value = protectHistoryId(key, "check:gateway-history");
  // A file from before this check takes the key it is opened with.
  db.prepare(
    "INSERT INTO history_key SELECT ? WHERE NOT EXISTS (SELECT 1 FROM history_key)"
  ).run(value);
  if (
    db.prepare("SELECT 1 FROM history_key WHERE check_value = ?").get(value) ===
    undefined
  ) {
    throw new HistoryReadFailure({
      message:
        "The history file was written with another key for its ids. Use that key again, or start with a new file.",
    });
  }
};

const hasTable = (db: DatabaseSync, name: string) =>
  db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

/** Whether the file has rows and nothing yet to tell whose key made their ids, as before that check. */
export const hasUnmarkedRows = (db: DatabaseSync | null) =>
  db !== null &&
  hasTable(db, "events") &&
  db.prepare("SELECT 1 FROM events LIMIT 1").get() !== undefined &&
  !(
    hasTable(db, "history_key") &&
    db.prepare("SELECT 1 FROM history_key").get() !== undefined
  );

export const openHistory = (
  Database: typeof DatabaseSync,
  path: string,
  key: HistoryKey,
  busyMs = busyTimeoutMs
) => {
  // A database in memory has no file, and one of that name would be left behind.
  if (path !== ":memory:") {
    mkdirSync(fsPath.dirname(path), { mode: 0o700, recursive: true });
    closeSync(openSync(path, "a", 0o600));
  }
  const db = new Database(path);
  try {
    db.exec(init);
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    migrateHistoryPrivacy(db, key);
    requireSameKey(db, key);
    addUtcDays(db);
    if (!hasTotals(db)) {
      transaction(db, () => {
        // Another writer may have finished while this connection waited.
        if (!hasTotals(db)) {
          db.exec(gatewaySchema);
        }
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};

export const localHistory = <A>(action: () => A) =>
  Effect.try({
    try: action,
    catch: (error) =>
      error instanceof HistoryReadFailure
        ? error
        : new HistoryReadFailure({
            message: "The gateway could not read or write its history file.",
          }),
  });

export const transaction = <A>(db: DatabaseSync, work: () => A) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

export const progressOf = (db: DatabaseSync, source: string) => {
  const row = db.prepare("SELECT * FROM progress WHERE source = ?").get(source);
  return row === undefined ? undefined : decodeProgress(row);
};

export const checkpointOf = (
  progress: Progress | undefined
): ImportCheckpoint | null =>
  progress === undefined ||
  progress.range_from === null ||
  progress.range_to === null
    ? null
    : {
        from: progress.range_from,
        to: progress.range_to,
        position:
          progress.before_ms === null
            ? null
            : { ms: progress.before_ms, id: progress.before_id },
      };

export const markAttempt = (db: DatabaseSync, source: string, now: number) => {
  db.prepare(`
    INSERT INTO progress(source, attempted) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET attempted = excluded.attempted
  `).run(source, now);
};

export const markError = (
  db: DatabaseSync,
  source: string,
  message: string
) => {
  db.prepare("UPDATE progress SET error = ? WHERE source = ?").run(
    message,
    source
  );
};

/** For a source nothing is imported for: only a saved page clears the error of the others. */
export const clearError = (db: DatabaseSync, source: string) => {
  db.prepare("UPDATE progress SET error = NULL WHERE source = ?").run(source);
};

export const beginRun = (
  db: DatabaseSync,
  source: string,
  run: ImportCheckpoint
) => {
  db.prepare(`
    UPDATE progress SET range_from = ?, range_to = ?, before_ms = NULL, before_id = NULL
    WHERE source = ?
  `).run(run.from, run.to, source);
};

const decodeZone = Schema.decodeUnknownOption(Schema.String);
export const storedZone = (db: DatabaseSync, source: string) =>
  decodeZone(
    db
      .prepare("SELECT time_zone FROM history_zone WHERE source = ?")
      .get(source)?.time_zone
  );

const isRegrouping = (db: DatabaseSync, source: string) =>
  db
    .prepare("SELECT 1 FROM history_zone_rebuild WHERE source = ?")
    .get(source) !== undefined;

const regrouping = () =>
  new HistoryReadFailure({
    message:
      "The history is being regrouped for a new time zone. Try again once that is done.",
  });

/** The zone of a source without rows, or a refusal when the file groups its days by another one. */
export const adoptZone = (db: DatabaseSync, source: string, zone: string) => {
  transaction(db, () => {
    if (isRegrouping(db, source)) {
      throw regrouping();
    }
    const stored = Option.getOrUndefined(storedZone(db, source));
    if (
      stored === undefined &&
      db.prepare("SELECT 1 FROM events WHERE source = ? LIMIT 1").get(source)
    ) {
      throw regrouping();
    }
    if (stored === undefined) {
      db.prepare("INSERT INTO history_zone VALUES (?, ?)").run(source, zone);
    } else if (stored !== zone) {
      throw new HistoryReadFailure({
        message: `The history file groups its days by ${stored}, not by ${zone}.`,
      });
    }
  });
};

export const insertEvents = (
  db: DatabaseSync,
  source: string,
  events: readonly HistoryEvent[]
) => {
  const insert = db.prepare(`
    INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source, id) DO NOTHING
  `);
  // A row behind the regrouping's position would keep the old day for good.
  if (isRegrouping(db, source)) {
    throw regrouping();
  }
  const zone = storedZone(db, source);
  if (Option.isNone(zone)) {
    throw new TypeError("History has no configured time zone");
  }
  let added = 0;
  let remember: ReturnType<DatabaseSync["prepare"]> | undefined;
  for (const row of events) {
    const inserted = Number(
      insert.run(
        source,
        row.id,
        row.at,
        usageDay(row.at, zone.value),
        row.hour,
        row.lab,
        row.model,
        row.account,
        Number(row.failed),
        row.status,
        row.known,
        ...row.tokens
      ).changes
    );
    added += inserted;
    if (inserted && row.opened !== undefined && row.lab === "codex") {
      remember ??= db.prepare(
        "INSERT INTO gateway_openings VALUES (?, ?, ?, ?)"
      );
      remember.run(source, row.id, row.opened, row.at);
    }
  }
  return added;
};

/** The events, rollups and next cursor become visible together. Only inserted rows reach the trigger. */
export const savePage = (
  db: DatabaseSync,
  source: string,
  run: ImportCheckpoint,
  events: readonly HistoryEvent[],
  next: ImportPosition | null,
  now: number
) =>
  transaction(db, () => {
    const added = insertEvents(db, source, events);
    if (next === null) {
      const first = firstImport(db, source);
      db.prepare(`
      UPDATE progress SET started = ?, covered_to = ?, synced = ?, error = NULL,
        range_from = NULL, range_to = NULL, before_ms = NULL, before_id = NULL
      WHERE source = ?
    `).run(first, run.to, now, source);
    } else {
      db.prepare(
        "UPDATE progress SET before_ms = ?, before_id = ?, error = NULL WHERE source = ?"
      ).run(next.ms, next.id, source);
    }
    return added;
  });

const fileSize = (path: string) => (existsSync(path) ? statSync(path).size : 0);

const fileBytes = (path: string) =>
  fileSize(path) + fileSize(`${path}-wal`) + fileSize(`${path}-shm`);

/** What the file takes, without the room of rows already deleted, which the next ones fill. */
export const usedBytes = (db: DatabaseSync, path: string) =>
  fileBytes(path) -
  Number(db.prepare("PRAGMA freelist_count").get()?.freelist_count ?? 0) *
    Number(db.prepare("PRAGMA page_size").get()?.page_size ?? 0);

export const trimCoverage = (db: DatabaseSync, cutoff: number) => {
  db.prepare("DELETE FROM gateway_coverage WHERE through <= ?").run(cutoff);
  db.prepare("UPDATE gateway_coverage SET since = ? WHERE since < ?").run(
    cutoff,
    cutoff
  );
};

const deleteOldestEvents = (db: DatabaseSync, limit: number) =>
  Number(
    transaction(db, () => {
      const oldest = db
        .prepare(
          "SELECT at FROM events ORDER BY at, source, id LIMIT 1 OFFSET ?"
        )
        .get(limit - 1);
      const { changes } = db
        .prepare(`
          DELETE FROM events WHERE (source, id) IN (
            SELECT source, id FROM events ORDER BY at, source, id LIMIT ?
          )
        `)
        .run(limit);
      // The days before that are no longer known, for every source that lost some.
      db.exec(
        "UPDATE progress SET started = (SELECT first_import FROM gateway_totals WHERE source = progress.source AND kind = 'import')"
      );
      if (oldest) {
        trimCoverage(db, Number(oldest.at) + 1);
      }
      return changes;
    })
  );

const emptyJournal = (db: DatabaseSync) =>
  db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy === 0;

/** SQLite's own code for a disk without room. */
const isFull = Schema.is(Schema.Struct({ errcode: Schema.Literal(13) }));
/** And for a file another program has locked. */
const isLocked = Schema.is(Schema.Struct({ errcode: Schema.Literal(5) }));

const HELD =
  "The gateway history file could not be made smaller while another program uses it. The next sync tries again.";
const FULL =
  "The gateway history file could not be made smaller: that needs about twice its size in free disk space. The next sync tries again.";

/** Give back the space of deleted rows, or say why that could not be done. */
const compact = (db: DatabaseSync): string | undefined => {
  try {
    db.exec("VACUUM");
  } catch (error) {
    if (isFull(error)) {
      return FULL;
    }
    if (isLocked(error)) {
      return HELD;
    }
    throw error;
  }
  return emptyJournal(db) ? undefined : HELD;
};

/**
 * New rows split packed pages, so a file just under its target is over it again within hours. This
 * much room lasts for about sixty syncs that each add a thousandth of the history.
 */
const ROOM = 0.15;
/** SQLite's own largest file. */
const NO_LIMIT = 4_294_967_294;

/**
 * Shrink the history file by dropping its oldest events until it fits the configured quota. It is
 * compacted before the first of them goes: where that fails, as on a full disk, no try drops more.
 *
 * `fetched` are the sources another process fetches. Such a fetch saves its oldest requests last, so what
 * goes meanwhile would leave a hole in it, or be all of another source: the limit waits until it is through.
 */
export const pruneToSize = (
  db: DatabaseSync,
  path: string,
  targetBytes: number,
  maxBytes: number,
  fetched: readonly string[] = []
): HistoryQuotaResult => {
  if (path === ":memory:") {
    return { bytesBefore: 0, bytesAfter: 0, rowsPruned: 0 };
  }
  if (fetched.some((source) => checkpointOf(progressOf(db, source)) !== null)) {
    db.exec(`PRAGMA max_page_count = ${NO_LIMIT}`);
    const bytes = fileBytes(path);
    return { bytesAfter: bytes, bytesBefore: bytes, rowsPruned: 0 };
  }
  const isHeld = !emptyJournal(db);
  const bytesBefore = fileBytes(path);
  let rowsPruned = 0;
  if (bytesBefore > targetBytes) {
    const goal = targetBytes * (1 - ROOM);
    // Held by a reader, each try would leave another whole copy in the journal.
    let unfinished = isHeld ? HELD : compact(db);
    let eventCount = Number(
      db.prepare("SELECT count(*) AS count FROM events").get()?.count ?? 0
    );
    while (unfinished === undefined && fileBytes(path) > goal) {
      const bytes = fileBytes(path);
      if (eventCount === 0) {
        if (bytes <= targetBytes) {
          break;
        }
        throw new HistoryReadFailure({
          message:
            "The gateway history database cannot fit the configured byte limit, even after pruning its events.",
        });
      }
      const proportion = Math.min(
        0.9,
        Math.max(0.05, ((bytes - goal) / bytes) * 1.1)
      );
      const removed = deleteOldestEvents(
        db,
        Math.max(1, Math.ceil(eventCount * proportion))
      );
      if (removed === 0) {
        throw new HistoryReadFailure({
          message:
            "The gateway history database could not prune enough old events to fit the configured byte limit.",
        });
      }
      rowsPruned += removed;
      eventCount -= removed;
      unfinished = compact(db);
    }
    if (unfinished !== undefined) {
      return {
        bytesAfter: fileBytes(path),
        bytesBefore,
        rowsPruned,
        unfinished,
      };
    }
  }
  const pageSize = Number(
    db.prepare("PRAGMA page_size").get()?.page_size ?? 4096
  );
  const maxPages = Math.max(1, Math.floor(maxBytes / pageSize));
  db.exec(`PRAGMA max_page_count = ${maxPages}`);
  return { bytesAfter: fileBytes(path), bytesBefore, rowsPruned };
};

export const claimPriceRefresh = (
  db: DatabaseSync,
  catalog: string,
  now: number
) =>
  db
    .prepare(`
    INSERT INTO prices(catalog, attempted) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET attempted = excluded.attempted WHERE prices.attempted <= excluded.attempted - 86400000
  `)
    .run(catalog, now).changes !== 0;

export const savePrices = (
  db: DatabaseSync,
  catalog: string,
  data: string | null,
  attempted: number
) => {
  // Keep the last good snapshot. A failed refresh is eligible again in 30 seconds.
  if (data === null) {
    db.prepare(
      "UPDATE prices SET attempted = attempted - 86400000 + 30000 WHERE catalog = ? AND attempted = ?"
    ).run(catalog, attempted);
    return;
  }
  db.prepare(
    "UPDATE prices SET data = ? WHERE catalog = ? AND attempted = ?"
  ).run(data, catalog, attempted);
};
