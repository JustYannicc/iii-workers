// PostgreSQL in memory, as the gateway's tests run it. One connection
// exercises the real PgClient, SQL and transactions. It cannot prove
// cross-session lock timing, a lost connection or a lost commit reply.
import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Layer } from "effect";

const stream = (db: PGlite) => {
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
      wire.push(Buffer.from(db.execProtocolRawSync(chunk)));
      done();
    },
  });
  return wire;
};

export const postgres = Layer.unwrap(
  Effect.acquireRelease(
    Effect.promise(async () => await PGlite.create()),
    (db) =>
      Effect.promise(async () => {
        await db.close();
      })
  ).pipe(
    Effect.map((db) =>
      PgClient.layer({
        stream: () => stream(db),
        ssl: false,
        minConnections: 1,
        maxConnections: 1,
      })
    )
  )
);
