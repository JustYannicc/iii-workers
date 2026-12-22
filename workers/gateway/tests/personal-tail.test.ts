import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { test } from "vitest";

import { personalDrain } from "../src/personal-drain.ts";
import { relayHttp } from "../src/relay.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { framingOf } from "../src/upstream-request.ts";
import { listenOn } from "./door-fixture.ts";
import { responseOf, until } from "./relay-fixtures.ts";

test.each(["completed", "interrupted"])(
  "a slow caller's buffered response is %s at shutdown",
  async (expected) => {
    // Queue more than the TCP send buffer, but less than the door's
    // high-water mark so the proxy can end before the caller reads.
    const body = Buffer.alloc(12 * 1024 * 1024, 32);
    const upstream = createServer((_req, res) => {
      res.end(body);
    });
    const port = await listenOn(upstream);
    const turns: TurnFacts[] = [];
    const sockets = new Set<Socket>();
    const queued = Promise.withResolvers<ServerResponse>();
    const server = createServer(
      { highWaterMark: 2 * body.length },
      (req, res) => {
        relayHttp(
          req,
          res,
          {
            url: new URL(`http://127.0.0.1:${port}`),
            connectMs: 2000,
            idleMs: 5000,
            totalMs: 10_000,
            instance: "main",
          },
          framingOf(req),
          (facts) => {
            turns.push(facts);
          }
        );
        queued.resolve(res);
      }
    );
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => {
        sockets.delete(socket);
      });
    });
    const stop = personalDrain(server);
    const address = await listenOn(server);
    const client = request({
      host: "127.0.0.1",
      port: address,
      path: "/v1/responses",
      agent: false,
    });
    try {
      client.end();
      const response = await responseOf(client);
      response.on("error", () => {});
      const reply = await queued.promise;
      await until("the queued tail", () => reply.writableEnded);
      assert.ok(reply.writableLength > 0);
      const stopping = stop(sockets, expected === "completed" ? 2000 : 40);
      assert.ok(!reply.destroyed);
      if (expected === "completed") {
        response.resume();
        await until("the whole response", () => response.complete);
      }
      await stopping;
      assert.equal(response.complete, expected === "completed");
      await until("the final record", () => turns.length > 0);
      assert.equal(turns.length, 1);
      assert.equal(turns[0]?.outcome, expected);
      assert.equal(
        turns[0]?.usageUnknown,
        expected === "completed" ? undefined : true
      );
    } finally {
      client.destroy();
      server.closeAllConnections();
      server.close();
      upstream.closeAllConnections();
      upstream.close();
    }
  }
);
