import type { DatabaseSync } from "node:sqlite";

import { Option, Schema } from "effect";

import {
  adoptZone,
  insertEvents,
  storedZone,
  transaction,
} from "./history-db.ts";
import type { HistoryEvent } from "./history-db.ts";

export interface Recording {
  readonly source: string;
  readonly run: string;
  readonly zone: string;
}

export interface LiveThrough {
  readonly run: string;
  readonly now: number;
}

// One span per uninterrupted run. The reading worker alone can vouch for time
// since its last write. Another worker opening the file sees only saved time.
export const recordingSpans = (
  db: DatabaseSync,
  source: string,
  current?: LiveThrough
) => {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'gateway_coverage'")
      .get()
  ) {
    return [];
  }
  return db
    .prepare(`
    SELECT since, through, run FROM gateway_coverage WHERE source = ? ORDER BY since
  `)
    .all(source)
    .map(({ since, through, run }) => ({
      from: Number(since),
      to: Math.max(
        Number(through),
        current && run === current.run ? current.now : 0
      ),
    }));
};

const withLabs = (db: DatabaseSync, events: readonly HistoryEvent[]) => {
  const latest = db.prepare(`
    SELECT lab FROM days WHERE account = ? ORDER BY day DESC, lab DESC LIMIT 1
  `);
  const seen = new Map<string, string>();
  return events.map((event) => {
    const { account } = event;
    if (!account) {
      return event;
    }
    const prior = seen.get(account) ?? latest.get(account)?.lab;
    const lab = Schema.is(Schema.NonEmptyString)(prior) ? prior : event.lab;
    seen.set(account, lab);
    return { ...event, lab };
  });
};

/** Commit the events and the time they cover together, independently of the import cursor. */
export const saveOwn = (
  db: DatabaseSync,
  { source, run, zone }: Recording,
  events: readonly HistoryEvent[],
  through: number
) => {
  const [first] = events;
  if (first && Option.isNone(storedZone(db, source))) {
    adoptZone(db, source, zone);
  }
  return transaction(db, () => {
    if (!first) {
      db.prepare(
        "UPDATE gateway_coverage SET through = max(through, ?) WHERE source = ? AND run = ?"
      ).run(through, source, run);
      return 0;
    }
    const added = insertEvents(db, source, withLabs(db, events));
    db.prepare(`
      INSERT INTO gateway_coverage(source, run, since, through) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET through = max(through, excluded.through)
    `).run(source, run, first.at, through);
    return added;
  });
};
