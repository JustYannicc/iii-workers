// The table in which a writer records its clean stops, with rows from the code of the release that
// will write it. This release only knows it, so that release can go back to this one. Once it
// writes the table itself, a scenario across both releases replaces this file.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { pool, start } from "./database.ts";
import { checkForRestore, installedAnew } from "./pool.ts";
import { current } from "./release.ts";
import { quarter } from "./writer.ts";

const minute = 60_000;
const first = start + quarter;
const second = start + 2 * quarter;
// One stop a later writer went on from, and one still open.
const stops = [
  {
    generation: 8,
    next: first,
    closed: first + minute,
    resumed: first + 600_000,
  },
  { generation: 9, next: second, closed: second + minute, resumed: null },
];

const stopped = async () => {
  const db = await installedAnew();
  await db.as(
    "pool_writer",
    Effect.gen(function* recordStops() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE IF NOT EXISTS gateway_usage_stops (
        pool text NOT NULL, generation bigint NOT NULL, next_bucket bigint NOT NULL,
        closed_at bigint NOT NULL, settled_at bigint NOT NULL, resumed_at bigint,
        PRIMARY KEY (pool, generation))`;
      for (const { generation, next, closed, resumed } of stops) {
        yield* sql`INSERT INTO gateway_usage_stops
          VALUES (${pool},${generation},${next},${closed},${closed},${resumed})`;
      }
    })
  );
  db.at(start + 3 * quarter);
  return db;
};

/** The restore check takes a database with recorded stops as complete. */
export const stopsKnown = async () => {
  await checkForRestore(await stopped(), current);
};

/** It knows this one form of the table, and only dates that have passed. */
export const otherStopsRefused = async (change: string, reason: string) => {
  const db = await stopped();
  await db.query(change);
  const outcome = await db.as(
    "postgres",
    current.inventory
      .inventory(
        true,
        {
          pool,
          firstBucket: 0,
          intervalDays: 181,
          restartFrom: 0,
          toolWeeks: true,
        },
        db.now()
      )
      .pipe(Effect.flip)
  );
  assert.equal(outcome, reason);
};
