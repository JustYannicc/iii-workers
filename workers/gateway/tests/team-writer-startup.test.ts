import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";

import { Effect, Layer, Redacted, Schema } from "effect";
import { testLayer } from "iii-effect";
import { WriterLeaseUnavailable } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import {
  managedLayer,
  statusHolder,
  TeamUnavailable,
} from "../src/team/runtime.ts";
import { freshDatabase } from "./team-postgres.ts";
import { configFor } from "./team-vault-fixture.ts";

const start = async (read: () => ReturnType<typeof configFor>) =>
  await Effect.runPromise(
    managedLayer(
      read,
      () => () => Effect.die("unexpected listener"),
      statusHolder()
    ).pipe(
      Layer.build,
      Effect.scoped,
      Effect.flip,
      Effect.provide(testLayer({ name: "pools" }))
    )
  );

test("a non-database startup refusal stays TeamUnavailable", async () => {
  const failure = await start(() => {
    throw new Error("private configuration");
  });
  assert.ok(failure instanceof TeamUnavailable);
  assert.ok(!JSON.stringify(failure).includes("private configuration"));
});

test.each(["create_lease_table", "acquire", "takeover"] as const)(
  "managed startup identifies a refused %s without echoing driver details",
  async (step) => {
    const db = await freshDatabase();
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      const refuse = step !== "acquire" || connections === 2;
      socket.once("data", () => {
        if (refuse) {
          const fields = Buffer.from(
            "SFATAL\0C28P01\0Mprivate login refused\0\0"
          );
          const header = Buffer.alloc(5);
          header.write("E");
          header.writeUInt32BE(fields.length + 4, 1);
          socket.end(Buffer.concat([header, fields]));
          return;
        }
        // Authenticate the table setup connection. The dedicated lease
        // acquisition connection gets the refusal above.
        socket.write(
          Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73])
        );
        socket.on("data", (chunk: Buffer) => {
          if (chunk[0] !== 88) {
            socket.write(db.execProtocolRawSync(chunk));
          }
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = Schema.decodeUnknownSync(
        Schema.Struct({ port: Schema.Int })
      )(server.address());
      const failure = await start(() => ({
        ...configFor("unused"),
        previous:
          step === "takeover" ? { owner: randomUUID(), generation: 7 } : null,
        pauseMs: 10_000,
        ttlMs: 30_000,
        renewMs: 5000,
        database: Redacted.make(
          `postgres://planted@127.0.0.1:${port}/postgres`
        ),
      }));
      assert.ok(failure instanceof WriterLeaseUnavailable);
      const expected = step === "takeover" ? "acquire" : step;
      assert.equal(failure.step, expected);
      assert.equal(failure.kind, "denied");
      assert.equal(failure.message, `${expected} denied`);
      assert.doesNotMatch(
        JSON.stringify(failure),
        /planted|private login|127\.0\.0\.1/u
      );
      assert.equal(connections, step === "acquire" ? 2 : 1);
    } finally {
      server.close();
      await db.close();
    }
  }
);
