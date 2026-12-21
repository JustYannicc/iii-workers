import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";

import { Effect, Redacted, Schema } from "effect";
import { test } from "vitest";

import { readPageStatus } from "../src/queries.ts";
import { monitorDatabase } from "../src/runtime.ts";

test("a silent Watch transaction loses its session and the next read opens another", async () => {
  let connections = 0;
  let commands = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.once("data", () => {
      // AuthenticationOk and ReadyForQuery. Never answer BEGIN.
      socket.write(
        Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])
      );
      socket.once("data", () => {
        commands += 1;
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(server.address());
    const url = Redacted.make(
      `postgres://reader@127.0.0.1:${address.port}/postgres`
    );
    const read = Effect.flip(readPageStatus());
    const failures = await Effect.runPromise(
      Effect.all([read, read]).pipe(Effect.provide(monitorDatabase(url, 250)))
    );
    assert.equal(connections, 2);
    assert.equal(commands, 2);
    for (const failure of failures) {
      assert.equal(failure._tag, "WatchUnavailable");
      assert.equal(failure.message, "Provider status unavailable");
    }
  } finally {
    server.close();
  }
});
