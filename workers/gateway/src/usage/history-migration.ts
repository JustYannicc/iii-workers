import type { DatabaseSync } from "node:sqlite";

import { protectHistoryId } from "./history-ids.ts";
import type { HistoryKey } from "./history-ids.ts";
import { rollUpDays } from "./history-schema.ts";

const version = (db: DatabaseSync) =>
  db.prepare("PRAGMA user_version").get()?.user_version;

const rekeyEvents = (db: DatabaseSync, key: HistoryKey) => {
  // Replacing the primary key moves a row. Page only through the old prefixes to visit it once.
  const page = db.prepare(`
    SELECT source, id, account FROM events
    WHERE (source, id) > (?, ?) AND (id GLOB 'event-sha256:*' OR id GLOB 'request:*')
    ORDER BY source, id LIMIT 2000
  `);
  const update = db.prepare(
    "UPDATE events SET id = ?, account = ? WHERE source = ? AND id = ?"
  );
  let source = "";
  let id = "";
  for (;;) {
    const rows = page.all(source, id);
    if (rows.length === 0) {
      break;
    }
    for (const row of rows) {
      source = String(row.source);
      id = String(row.id);
      const account = String(row.account);
      const privateAccount =
        account.startsWith("import:") || account.startsWith("unknown:");
      update.run(
        protectHistoryId(key, id),
        privateAccount ? protectHistoryId(key, account) : account,
        source,
        id
      );
    }
  }
  db.exec("DELETE FROM days");
  db.exec(rollUpDays(""));
};

/** Protect identifiers from older imports and remove their saved refusal fingerprints. */
export const migrateHistoryPrivacy = (db: DatabaseSync, key: HistoryKey) => {
  if (version(db) === 0) {
    db.exec(
      "PRAGMA secure_delete = ON; PRAGMA temp_store = FILE; BEGIN IMMEDIATE"
    );
    try {
      // An upgrade may have completed while this connection waited for the write lock.
      if (version(db) === 0) {
        const legacy = db
          .prepare(
            "SELECT 1 FROM pragma_table_info('progress') WHERE name = 'refused'"
          )
          .get();
        if (legacy === undefined) {
          db.exec("PRAGMA user_version = 2");
        } else {
          rekeyEvents(db, key);
          db.exec(
            "ALTER TABLE progress DROP COLUMN refused; PRAGMA user_version = 1"
          );
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (version(db) === 1) {
    // Rebuild the file to clear fingerprints and digests left on old free pages.
    db.exec("VACUUM");
    if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy !== 0) {
      throw new Error("Could not clear the old gateway history journal.");
    }
    db.exec("PRAGMA user_version = 2");
  }
};
