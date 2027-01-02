import type { DatabaseSync } from "node:sqlite";

import { Option, Schema } from "effect";

import { usageDay } from "./calendar.ts";
import { storedZone, transaction, trimCoverage } from "./history-db.ts";
import { firstImport } from "./history-totals.ts";

const BATCH_ROWS = 2000;
const decodeBatch = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ at: Schema.Int, id: Schema.String }))
);
const decodeSources = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ source: Schema.String }))
);
const decodeRebuild = Schema.decodeUnknownSync(
  Schema.Struct({ time_zone: Schema.String, after_id: Schema.String })
);

export const rebucketBatch = (db: DatabaseSync, source: string, zone: string) =>
  transaction(db, () => {
    const raw = db
      .prepare(
        "SELECT time_zone, after_id FROM history_zone_rebuild WHERE source = ?"
      )
      .get(source);
    if (
      raw === undefined &&
      Option.getOrUndefined(storedZone(db, source)) === zone
    ) {
      return false;
    }
    const rebuild = raw === undefined ? undefined : decodeRebuild(raw);
    const after = rebuild?.time_zone === zone ? rebuild.after_id : "";
    const rows = decodeBatch(
      db
        .prepare(
          "SELECT id, at FROM events WHERE source = ? AND id > ? ORDER BY id LIMIT ?"
        )
        .all(source, after, BATCH_ROWS)
    );
    const last = rows.at(-1);
    if (last === undefined) {
      db.prepare(`INSERT INTO history_zone VALUES (?, ?)
        ON CONFLICT DO UPDATE SET time_zone = excluded.time_zone`).run(
        source,
        zone
      );
      db.prepare("DELETE FROM history_zone_rebuild WHERE source = ?").run(
        source
      );
      return false;
    }
    const move = db.prepare(
      "UPDATE events SET day = ? WHERE source = ? AND id = ? AND day <> ?"
    );
    for (const { at, id } of rows) {
      const day = usageDay(at, zone);
      move.run(day, source, id, day);
    }
    db.prepare(`INSERT INTO history_zone_rebuild VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET time_zone = excluded.time_zone, after_id = excluded.after_id`).run(
      source,
      zone,
      last.id
    );
    return true;
  });

export const historySources = (db: DatabaseSync) =>
  decodeSources(
    db
      .prepare(
        "SELECT source FROM progress UNION SELECT source FROM gateway_coverage"
      )
      .all()
  ).map(({ source }) => source);

export const pruneBatch = (db: DatabaseSync, source: string, cutoff: number) =>
  transaction(db, () => {
    trimCoverage(db, cutoff);
    const removed = db
      .prepare(`
      DELETE FROM events WHERE (source, id) IN (
        SELECT source, id FROM events WHERE source = ? AND at < ? ORDER BY at LIMIT ?
      )
    `)
      .run(source, cutoff, BATCH_ROWS).changes;
    if (removed !== 0) {
      db.prepare("UPDATE progress SET started = ? WHERE source = ?").run(
        firstImport(db, source),
        source
      );
    }
    return Number(removed) === BATCH_ROWS;
  });
