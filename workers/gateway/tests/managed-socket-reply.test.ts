import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import path from "node:path";

import { Exit } from "effect";
import { onTestFinished, test } from "vitest";

import { peerPolicy } from "../src/managed/access-limits.ts";
import { managedListener } from "../src/managed/door.ts";
import type { Target } from "../src/managed/exchange.ts";
import { listenOn } from "./door-fixture.ts";
import { accepting, directory, open, recorder } from "./team-socket-fixture.ts";

// The worker closes a Unix stream on EOF. Finishing the HTTP request must
// leave the socket writable while the worker prepares the response.
test.each(["/v1/models", "/v1/responses", "/access/v1/device/start"])(
  "keeps the Unix socket open for a delayed reply to %s",
  async (route) => {
    const file = path.join(directory(), "reply.sock");
    const received = Promise.withResolvers<boolean>();
    const release = Promise.withResolvers<boolean>();
    const waitForReply = async () => {
      received.resolve(true);
      await release.promise;
    };
    const { options } = recorder();
    const { exit } = await open(file, accepting, {
      ...options,
      access: async (req, res) => {
        const end = once(req, "end");
        req.resume();
        await end;
        await waitForReply();
        res.end('{"ok":true}');
      },
      authorize: async () =>
        await Promise.resolve({
          recheck: async () => {
            await Promise.resolve();
          },
          discover: async () => {
            await waitForReply();
            return [];
          },
          dispatch: async (_request, output): Promise<undefined> => {
            await waitForReply();
            assert.ok(output.write);
            await output.write(Buffer.from('{"ok":true}'), false);
          },
        }),
    });
    assert.ok(Exit.isSuccess(exit));

    const sockets: Socket[] = [];
    const target: Target = {
      connect: async () => {
        const socket = connect(file).pause();
        sockets.push(socket);
        await once(socket, "connect");
        return socket;
      },
      ready: async () => await Promise.resolve(true),
      connectMs: 2000,
      idleMs: 5000,
      totalMs: 10_000,
    };
    const door = createServer();
    const statuses: number[] = [];
    managedListener(
      peerPolicy({}),
      () => target,
      (event) => {
        statuses.push(event.status);
      }
    )(door);
    onTestFinished(() => {
      door.close();
      door.closeAllConnections();
    });
    const port = await listenOn(door);
    const headers = new Headers({ "content-type": "application/json" });
    if (route !== "/access/v1/device/start") {
      headers.set("authorization", "Bearer fixture");
    }
    const response = fetch(
      `http://127.0.0.1:${port}${route}`,
      route === "/v1/models"
        ? { headers }
        : {
            method: "POST",
            headers,
            body: route === "/v1/responses" ? '{"model":"test"}' : "{}",
          }
    );
    try {
      assert.equal(
        await Promise.race([received.promise, response.then(() => false)]),
        true
      );
      assert.equal(sockets.length, 1);
      assert.equal(sockets[0]?.writableEnded, false);
      assert.equal(sockets[0]?.writable, true);
    } finally {
      release.resolve(true);
    }
    const answer = await response;
    assert.equal(answer.status, 200);
    assert.deepEqual(
      await answer.json(),
      route === "/v1/models" ? { object: "list", data: [] } : { ok: true }
    );
    assert.deepEqual(statuses, [200]);
  }
);
