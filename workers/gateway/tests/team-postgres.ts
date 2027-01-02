// PostgreSQL in memory. One connection exercises the real PgClient, SQL,
// transactions and lease checks. It cannot prove cross-session lock timing.
import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

// Tests that supply their own hold counts still need the router's table
// in the same schema as the journal.
export const createRouteState = Effect.gen(function* routeTable() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE gateway_route_state(pool text PRIMARY KEY, body text NOT NULL)`;
});

let blank: Promise<Blob> | undefined;

/**
 * A database nobody has used. Setting PostgreSQL up takes seconds, so a test file does it once:
 * its first case gets that database, and every later one a copy of how it was before anybody used
 * it.
 */
export const freshDatabase = async (): Promise<PGlite> => {
  if (blank !== undefined) {
    return await PGlite.create({ loadDataDir: await blank });
  }
  const created = PGlite.create();
  const dump = async () => {
    const db = await created;
    return await db.dumpDataDir("none");
  };
  blank = dump();
  await blank;
  return await created;
};

interface WireFaults {
  readonly withhold?: (response: Buffer) => boolean;
  readonly loseCommit?: () => boolean;
  readonly beforeRollbackReply?: () => void;
  /** Sees each packet. The client waits for its answer before the next one. */
  readonly onPacket?: (packet: Buffer) => void;
}

export const postgresWire = (
  db: PGlite,
  { loseCommit, beforeRollbackReply, onPacket, withhold }: WireFaults
) => {
  let startup = true;
  const wire = new Duplex({
    read() {
      /* A query write supplies all the response bytes. */
    },
    write(chunk: Buffer, _encoding, done) {
      if (startup) {
        startup = false;
        // AuthenticationOk and ReadyForQuery for the existing session.
        wire.push(
          Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])
        );
        done();
        return;
      }
      if (chunk[0] === 88) {
        done();
        return;
      }
      onPacket?.(chunk);
      const response = Buffer.from(db.execProtocolRawSync(chunk));
      if (beforeRollbackReply && response.includes("ROLLBACK\0")) {
        beforeRollbackReply();
      }
      // PostgreSQL has executed COMMIT. Disconnect before PgClient sees
      // CommandComplete. A new connection still observes the same database.
      if (loseCommit && response.includes("COMMIT\0") && loseCommit()) {
        wire.destroy(new Error("lost commit response"));
      } else if (withhold?.(response) !== true) {
        wire.push(response);
      }
      done();
    },
  });
  return wire;
};

export const postgresWithFaults = (faults: WireFaults) =>
  Layer.unwrap(
    Effect.acquireRelease(Effect.promise(freshDatabase), (db) =>
      Effect.promise(async () => {
        await db.close();
      })
    ).pipe(
      Effect.map((db) =>
        PgClient.layer({
          stream: () => postgresWire(db, faults),
          ssl: false,
          minConnections: 1,
          maxConnections: 1,
        })
      )
    )
  );

export const postgres = postgresWithFaults({});
