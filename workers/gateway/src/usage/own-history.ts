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
    // Only recent turns need their first response time. The event itself keeps its end time.
    db.prepare("DELETE FROM gateway_openings WHERE finished < ?").run(
      through - 300_000
    );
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

export interface UsageReading {
  readonly at: number;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly account: string;
}

// The proxy starts timing at execution. A 20 s wait upstream put the first
// response frame 20.135 s later. Allow a second of slack on either end.
const firstFrameWaitMs = 20_000;
const clockSlackMs = 1000;

export const attributeUsage = (
  db: DatabaseSync,
  source: string,
  readings: readonly UsageReading[],
  ready: number
) =>
  transaction(db, () => {
    const candidates = db.prepare(`
    SELECT e.id FROM gateway_openings AS o CROSS JOIN events AS e
    WHERE o.source = ? AND o.opened BETWEEN ? AND ?
      AND e.source = o.source AND e.id = o.id
      AND e.id GLOB 'gateway-ws:*' AND e.lab = 'codex' AND e.account = ''
      AND e.model = ? AND e.input = ? AND e.output = ?
  `);
    const assign = db.prepare(
      "UPDATE events SET account = ? WHERE source = ? AND id = ? AND account = ''"
    );
    // Decide both directions before changing any row. Even a reading with two
    // candidates rules out another reading for either of them.
    const claims = new Map<string, number | undefined>();
    const waiting: number[] = [];
    for (const [index, reading] of readings.entries()) {
      const { at, model, input, output } = reading;
      const rows = candidates.all(
        source,
        at - clockSlackMs,
        at + firstFrameWaitMs + clockSlackMs,
        model,
        input,
        output
      );
      if (!rows.length) {
        waiting.push(index);
      }
      for (const row of rows) {
        const id = String(row.id);
        claims.set(
          id,
          rows.length === 1 && !claims.has(id) ? index : undefined
        );
      }
    }
    for (const [id, index] of claims) {
      if (index === undefined) {
        continue;
      }
      const reading = readings[index];
      if (index >= ready) {
        waiting.push(index);
      } else if (reading) {
        assign.run(reading.account, source, id);
      }
    }
    return waiting;
  });
