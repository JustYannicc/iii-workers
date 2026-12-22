import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";

import { Effect, Redacted } from "effect";
import { waitFor } from "iii-effect";
import { completedPauses, release } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { isBlockedBeforeSend, proxyClient } from "../src/proxy/client.ts";
import { sonnet } from "./claude-routes.ts";
import { occupy, start } from "./team-pause-fixture.ts";
import { postgres } from "./team-postgres.ts";
import { directory } from "./team-socket-fixture.ts";

test("only a completed suspension advances the local observation", async () => {
  await Effect.runPromise(
    Effect.gen(function* pauses() {
      const { runtime, scheduler, elapsed, confirmations } = yield* start();
      const { token } = runtime;
      const transferred = JSON.stringify({
        generation: token.generation,
        owner: token.owner,
        pool: token.pool,
      });
      assert.equal(JSON.stringify(token), transferred);
      assert.equal(completedPauses(structuredClone(token)), undefined);
      assert.equal(completedPauses(token), 0);
      yield* elapsed.adjust(5000);
      yield* scheduler.adjust(5000);
      assert.equal(completedPauses(token), 0);
      for (const before of [0, 1]) {
        const resume = yield* occupy;
        yield* elapsed.adjust(5000);
        yield* scheduler.adjust(5000);
        yield* elapsed.adjust(5000);
        yield* scheduler.adjust(5000);
        assert.equal(runtime.fresh(), false);
        assert.equal(completedPauses(token), before);
        yield* resume;
        yield* scheduler.adjust(250);
        yield* waitFor("same owner resumed", runtime.fresh);
        assert.equal(completedPauses(token), before + 1);
        assert.equal(JSON.stringify(token), transferred);
      }
      assert.deepEqual(confirmations, [25_000, 25_000, 25_000, 25_000]);
      yield* release(token);
      yield* elapsed.adjust(10_000);
      yield* scheduler.adjust(5000);
      yield* runtime.stopped;
      assert.equal(runtime.fresh(), false);
      assert.equal(completedPauses(token), 2);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test.each(["last-resort", "ordinary"])(
  "a pause completed before socket connection leaves no %s bytes on the wire",
  async (kind) => {
    const socket = path.join(directory(), "connect.sock");
    const closed = Promise.withResolvers<number>();
    const server = createServer((req, res) => {
      req.resume();
      res.end();
    });
    server.once("connection", (peer) => {
      peer.once("close", () => {
        closed.resolve(peer.bytesRead);
      });
    });
    server.listen(socket);
    await once(server, "listening");
    try {
      let pauses = 0;
      const client = proxyClient(
        socket,
        randomBytes(32).toString("hex"),
        undefined,
        () => true
      );
      const pending = client.dispatch(
        { id: "test", account: "one", model: sonnet, provider: "claude" },
        "/v1/messages",
        Buffer.from("{}"),
        undefined,
        kind === "ordinary"
          ? undefined
          : Redacted.make(randomBytes(32).toString("hex")),
        () => pauses === 0
      );
      pauses += 1;
      await assert.rejects(pending, isBlockedBeforeSend);
      assert.equal(await closed.promise, 0);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
);
