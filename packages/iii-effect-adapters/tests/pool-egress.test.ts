import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import path from "node:path";

import { Context, Effect, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import { test } from "vitest";

import { egressStatus, egressVerify } from "../src/egress-contracts.ts";
import { serveEgress } from "../src/pool-egress.ts";
import { pass } from "./support/office-route.ts";
import { testWorker } from "./support/test-worker.ts";

const Owner = Context.Service<{ readonly owned: boolean }>("test/owner");

const connect = (host: string, port = 443) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, host.length]),
    Buffer.from(host),
    Buffer.from([Math.floor(port / 256), port % 256]),
  ]);

const exchange = (pathName: string, bytes: Buffer) =>
  Effect.promise(async () => {
    const client = createConnection(pathName);
    const parts: Buffer[] = [];
    client.on("data", (data: Buffer) => {
      parts.push(data);
    });
    const done = once(client, "close");
    client.write(Buffer.concat([Buffer.from([5, 1, 0]), bytes]));
    await done;
    return Buffer.concat(parts);
  });

test("the private socket admits only an exact domain through the verified gate", async (t) => {
  const directory = mkdtempSync("/tmp/egress-");
  const socket = path.join(directory, "gate");
  const seen: Buffer[] = [];
  const gate = createServer((conn) => {
    conn.once("data", (bytes) => {
      assert.deepEqual(bytes, Buffer.from([5, 1, 0]));
      conn.write(Buffer.from([5, 0]));
      conn.once("data", (data) => {
        seen.push(data);
        conn.end("ok");
      });
    });
  });
  t.onTestFinished(() => {
    gate.close();
    rmSync(directory, { recursive: true, force: true });
  });
  gate.listen(0, "127.0.0.1");
  await once(gate, "listening");
  const address = gate.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const { port } = address;
  const route = "test";
  const host = "service.example";
  const state = {
    up: true,
    exit: "first",
    ip: "192.0.2.1",
    direct: "192.0.2.2",
    owned: true,
    fresh: true,
    changed: false,
  };
  const stock = serve(
    implement(egressStatus, () =>
      Effect.sync(() => ({
        route,
        up: state.up,
        locked: true,
        proxy: `socks5h://127.0.0.1:${port}`,
        listening: { socks: true, http: null },
        since: 1,
        exit_node: { name: state.exit, online: true, in_use: true },
      }))
    ),
    implement(egressVerify, () =>
      Effect.sync(() => {
        const { exit } = state;
        if (state.changed) {
          state.exit = "second";
        }
        return {
          route,
          ok: true,
          expected_by: "list" as const,
          exit_node: exit,
          address_seen: state.ip,
          direct_address: state.direct,
        };
      })
    )
  ).pipe(
    Layer.provideMerge(testWorker()),
    Layer.provideMerge(TestClock.layer())
  );
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const options = {
        socket,
        route,
        port,
        hosts: [host],
        exits: { first: ["192.0.2.1"], second: ["192.0.2.3"] },
        fresh: () => state.fresh,
        check: Owner.use((owner) =>
          owner.owned ? Effect.void : Effect.fail("lost")
        ),
      };
      assert.equal(
        (yield* Effect.flip(serveEgress({ ...options, hosts: ["*.example"] })))
          ._tag,
        "EgressUnavailable"
      );
      yield* Effect.scoped(serveEgress(options));
      const { ready } = yield* serveEgress(options);
      const duplicate = yield* Effect.flip(Effect.scoped(serveEgress(options)));
      assert.equal(duplicate._tag, "EgressUnavailable");
      assert.equal(yield* ready, true);
      const ask = connect(host);
      assert.deepEqual(
        yield* exchange(socket, ask),
        Buffer.from([5, 0, 111, 107])
      );
      assert.deepEqual(seen, [ask]);
      const refused = Buffer.from([5, 0]);
      for (const bytes of [
        connect("other.example"),
        connect(host, 80),
        connect("127.0.0.1"),
        Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 1, 187]),
      ]) {
        assert.deepEqual(yield* exchange(socket, bytes), refused);
      }
      state.fresh = false;
      assert.deepEqual(yield* exchange(socket, ask), refused);
      assert.deepEqual(seen, [ask]);
      state.fresh = true;
      state.up = false;
      assert.equal(yield* ready, false);
      assert.deepEqual(yield* exchange(socket, ask), refused);
      state.up = true;
      state.direct = state.ip;
      yield* pass(6);
      assert.equal(yield* ready, false);
      state.direct = "192.0.2.2";
      state.changed = true;
      yield* pass(6);
      assert.deepEqual(yield* exchange(socket, ask), refused);
      state.changed = false;
      yield* pass(6);
      assert.equal(yield* ready, false);
      state.ip = "192.0.2.3";
      yield* pass(6);
      assert.equal(yield* ready, true);
      assert.deepEqual(
        yield* exchange(socket, ask),
        Buffer.from([5, 0, 111, 107])
      );
      state.owned = false;
      assert.deepEqual(yield* exchange(socket, ask), refused);
      assert.deepEqual(seen, [ask, ask]);
    }).pipe(
      Effect.scoped,
      Effect.provideService(Owner, state),
      Effect.provide(stock)
    )
  );
});
