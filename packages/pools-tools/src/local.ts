import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import { graceMs, decodeRow, valid, weekOf } from "./catalog.ts";
import type { Counter } from "./catalog.ts";
import { configuration, derive } from "./signal.ts";
import type { Client } from "./signal.ts";

export const settings = (home: string) => {
  const folder = nodePath.join(home, ".config", "pools");
  const file = nodePath.join(folder, "tools.json");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65_536) {
    return;
  }
  const config = configuration(readFileSync(file, "utf-8"));
  const url = new URL(config.origin);
  if (url.protocol !== "https:" || url.origin !== config.origin) {
    return;
  }
  const dir = nodePath.join(folder, "counts");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.mode % 0o100 !== 0) {
    return;
  }
  // A different destination cannot drain this origin's counters.
  const partition = createHash("sha256").update(url.origin).digest("hex");
  return {
    bindings: config.bindings,
    origin: url.origin,
    path: nodePath.join(dir, `${partition}.db`),
  };
};

const transact = <A>(
  path: string,
  now: number,
  use: (db: DatabaseSync) => A
): A => {
  const db = new DatabaseSync(path, { timeout: 100 });
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS counts (
        week TEXT NOT NULL, connector TEXT NOT NULL, action TEXT NOT NULL,
        count INTEGER NOT NULL, failures INTEGER,
        PRIMARY KEY (week, connector, action))`);
    db.prepare("DELETE FROM counts WHERE week < ? OR week > ?").run(
      weekOf(now - graceMs),
      weekOf(now)
    );
    const value = use(db);
    db.exec("COMMIT");
    return value;
  } finally {
    db.close();
  }
};

export const observe = (
  home: string,
  client: Client,
  event: string,
  now: number
) => {
  const config = settings(home);
  if (!config) {
    return;
  }
  const row = derive(client, config.bindings, event, now);
  if (!row) {
    return;
  }
  transact(config.path, now, (db) => {
    db.prepare(`INSERT INTO counts VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (week, connector, action) DO UPDATE SET
       count = count + excluded.count, failures = failures + excluded.failures`).run(
      row.week,
      row.connector,
      row.action,
      row.count,
      row.failures ?? null
    );
  });
};

// Drain before the request. Never replay an upload whose outcome is unknown.
export const drain = (path: string, now: number): Counter[] =>
  transact(path, now, (db) => {
    const rows = db
      .prepare("SELECT week, connector, action, count, failures FROM counts")
      .all();
    db.exec("DELETE FROM counts");
    return rows.flatMap((raw) => {
      if (raw.failures === null) {
        delete raw.failures;
      }
      const row = decodeRow(raw);
      return row._tag === "Some" && valid(row.value, now) ? [row.value] : [];
    });
  });
