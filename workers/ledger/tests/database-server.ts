// PostgreSQL in memory behind a real loopback port, so a test can take the
// database away and give it back. Sessions come one after the other: it
// cannot prove locks between them.
import { once } from "node:events";
import { createServer } from "node:net";
import type { Socket } from "node:net";

import { PGlite } from "@electric-sql/pglite";
import { Schema } from "effect";

const Address = Schema.Struct({ port: Schema.Int });
const never = () => false;

export const databaseServer = async () => {
  const db = await PGlite.create();
  const sockets = new Set<Socket>();
  // Decides over each message whether the connection is lost before it runs.
  let lose: (message: Buffer) => boolean = never;
  // Decides over each message whether the database stands still from it on:
  // it takes connections and messages and answers none, like a frozen host.
  let freeze: (message: Buffer) => boolean = never;
  let still = false;
  let connections = 0;
  const serve = (socket: Socket) => {
    connections += 1;
    sockets.add(socket);
    let startup = true;
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("close", () => {
      sockets.delete(socket);
    });
    socket.on("data", (message: Buffer) => {
      still ||= freeze(message);
      if (still) {
        return;
      }
      if (startup) {
        startup = false;
        // A session the last client left inside a transaction starts clean.
        db.execProtocolRawSync(
          Buffer.concat([
            Buffer.from([81, 0, 0, 0, 13]),
            Buffer.from("ROLLBACK\0"),
          ])
        );
        // AuthenticationOk and ReadyForQuery for the existing session.
        socket.write(
          Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])
        );
      } else if (lose(message)) {
        socket.destroy();
      } else if (message[0] !== 88) {
        socket.write(db.execProtocolRawSync(message));
      }
    });
  };
  let server = createServer(serve);
  const listen = async (at: number) => {
    server.listen(at, "127.0.0.1");
    await once(server, "listening");
  };
  await listen(0);
  const { port: at } = Schema.decodeUnknownSync(Address)(server.address());
  const away = async () => {
    const closed = once(server, "close");
    server.close();
    for (const socket of sockets) {
      socket.destroy();
    }
    await closed;
  };
  return {
    url: `postgres://ledger:test@127.0.0.1:${at}/postgres`,
    sql: async (text: string) => await db.exec(text),
    connections: () => connections,
    loseWhen: (condition: (message: Buffer) => boolean) => {
      lose = condition;
    },
    standStillWhen: (condition: (message: Buffer) => boolean) => {
      freeze = condition;
    },
    standsStill: () => still,
    // Runs again, without the sessions of whoever gave up meanwhile.
    goOn: () => {
      freeze = never;
      still = false;
      for (const socket of sockets) {
        socket.destroy();
      }
    },
    away,
    back: async () => {
      server = createServer(serve);
      await listen(at);
    },
    close: async () => {
      if (server.listening) {
        await away();
      }
      await db.close();
    },
  };
};
