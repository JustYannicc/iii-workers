// PostgreSQL in memory, as the gateway's tests run it. One connection
// exercises the real PgClient, SQL and transactions, not cross-session locks.
import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Layer } from "effect";

let blank: Promise<Blob> | undefined;

/**
 * A database nobody has used. Setting PostgreSQL up takes seconds, so a test file does it once:
 * its first case gets that database, and every later one a copy of how it was before anybody used
 * it.
 */
const freshDatabase = async (): Promise<PGlite> => {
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

type LoseReply = (response: Buffer) => boolean;

const stream = (db: PGlite, loseReply: LoseReply) => {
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
      const response = Buffer.from(db.execProtocolRawSync(chunk));
      // The database executed the statement. A replacement connection can
      // inspect the result even if PgClient never saw CommandComplete.
      if (loseReply(response)) {
        wire.destroy(new Error("private driver detail"));
      } else {
        wire.push(response);
      }
      done();
    },
  });
  return wire;
};

export const postgresWithLoss = (loseReply: LoseReply) =>
  Layer.unwrap(
    Effect.acquireRelease(Effect.promise(freshDatabase), (db) =>
      Effect.promise(async () => {
        await db.close();
      })
    ).pipe(
      Effect.map((db) =>
        PgClient.layer({
          stream: () => stream(db, loseReply),
          ssl: false,
          minConnections: 1,
          maxConnections: 1,
        })
      )
    )
  );

export const postgres = postgresWithLoss(() => false);
