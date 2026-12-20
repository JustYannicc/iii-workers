// Watch's own PostgreSQL driver over PGlite (PostgreSQL in WebAssembly), for monitor tests that
// need PostgreSQL's SQL: row locks, savepoints and `SET LOCAL`. The driver speaks the wire
// protocol to a stream; this answers the startup itself and hands every later message to PGlite
// unchanged, so statements, parameters and result decoding are the ones production uses.
//
// What it does not show: PGlite is one session. A transaction holds it until it ends, and there
// is no second connection to conflict with, so lock waits cannot happen here.
import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import type { PGliteInterface } from "@electric-sql/pglite";

const sslRequest = 80_877_103;
const terminate = 0x58;

const message = (type: string, body: Uint8Array) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const text = (value: string) => Buffer.from(`${value}\0`, "utf-8");
const parameters = [
  ["server_version", "17"],
  ["server_encoding", "utf-8"],
  ["client_encoding", "utf-8"],
  ["DateStyle", "ISO, MDY"],
  ["TimeZone", "UTC"],
  ["integer_datetimes", "on"],
  ["standard_conforming_strings", "on"],
] as const;
const ready = Buffer.concat([
  message("R", Buffer.alloc(4)),
  ...parameters.map(([name, value]) =>
    message("S", Buffer.concat([text(name), text(value)]))
  ),
  message("K", Buffer.alloc(8)),
  message("Z", Buffer.from("I")),
]);

// Complete messages from the front of `pending`, and where they end.
const complete = (pending: Buffer) => {
  let end = 0;
  let closing = false;
  while (pending.length - end >= 5) {
    const length = pending.readInt32BE(end + 1);
    if (pending.length - end < length + 1) {
      break;
    }
    closing ||= pending[end] === terminate;
    end += length + 1;
  }
  return { end, closing };
};

const session = (db: PGliteInterface) => () => {
  let pending = Buffer.alloc(0);
  let started = false;
  let queue = Promise.resolve();
  // One batch at a time, in order: PGlite is one session.
  const forward = async (batch: Buffer, closing: boolean) => {
    try {
      if (batch.length > 0) {
        const answer = await db.execProtocolRaw(batch);
        if (answer.length > 0) {
          stream.push(Buffer.from(answer));
        }
      }
      if (closing) {
        stream.push(null);
        stream.destroy();
      }
    } catch (error) {
      stream.destroy(new Error("PGlite session failed", { cause: error }));
    }
  };
  const stream: Duplex = new Duplex({
    read: () => {
      // Responses are pushed as PGlite answers.
    },
    write: (chunk: Buffer, _encoding, done) => {
      pending = Buffer.concat([pending, chunk]);
      while (!started && pending.length >= 8) {
        const length = pending.readInt32BE(0);
        if (pending.length < length) {
          break;
        }
        const code = pending.readInt32BE(4);
        pending = pending.subarray(length);
        if (code === sslRequest) {
          stream.push(Buffer.from("N"));
        } else {
          started = true;
          stream.push(ready);
        }
      }
      const { end, closing } = complete(pending);
      const batch = pending.subarray(0, closing ? end - 5 : end);
      pending = pending.subarray(end);
      const previous = queue;
      queue = (async () => {
        await previous;
        await forward(batch, closing);
      })();
      done();
    },
  });
  return stream;
};

// PGlite takes seconds to start, so a test file starts one and clones it per test.
export const startPostgres = async () => await PGlite.create();

// One client on one session, as Watch's own tests on a real server use it.
export const pgliteClient = (db: PGliteInterface) =>
  PgClient.layer({
    stream: session(db),
    username: "postgres",
    database: "postgres",
    maxConnections: 1,
  });
