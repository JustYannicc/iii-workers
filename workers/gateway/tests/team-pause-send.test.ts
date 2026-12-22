import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { ChannelListener } from "node:diagnostics_channel";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { createServer } from "node:http";
import { Socket } from "node:net";
import path from "node:path";

import { Schema } from "effect";
import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { parseInference } from "../src/team/request.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";
import { directory } from "./team-socket-fixture.ts";

// A completed pause leaves the writer fresh. Only the count of pauses the
// final check started from can stop the send.
test.each([
  "before connect",
  "at connect",
  "completed pause before connect",
  "completed pause at connect",
  "lost reply",
])(
  "a proxy send settles according to what could have left the socket (%s)",
  async (phase) => {
    const socket = path.join(directory(), "dispatch.sock");
    const closed = Promise.withResolvers<number>();
    let received = "";
    const server = createServer((req) => {
      req.setEncoding("utf-8");
      req.on("data", (chunk: string) => {
        received += chunk;
      });
      req.once("end", () => {
        req.socket.destroy();
      });
    });
    server.once("connection", (peer) => {
      peer.once("close", () => {
        closed.resolve(peer.bytesRead);
      });
    });
    server.listen(socket);
    await once(server, "listening");
    try {
      let current = true;
      let connected = false;
      let pauses = 0;
      const lapse = () => {
        if (phase.startsWith("completed pause")) {
          pauses += 1;
        } else {
          current = false;
        }
      };
      const client = proxyClient(
        socket,
        randomBytes(32).toString("hex"),
        undefined,
        () => current
      );
      // Observe the actual client socket before the HTTP request attaches
      // its connect listener. No other request runs inside this subscription.
      const created = channel("net.client.socket");
      const isClient = Schema.is(
        Schema.Struct({ socket: Schema.instanceOf(Socket) })
      );
      const watch: ChannelListener = (event) => {
        if (isClient(event)) {
          event.socket.once("connect", () => {
            connected = true;
            if (phase.endsWith("at connect")) {
              lapse();
            }
          });
        }
      };
      const { authorize, calls, holds } = fixture(undefined, undefined, {
        fresh: () => true,
        completedPauses: () => pauses,
        dispatch: async (...args) => {
          created.subscribe(watch);
          let pending: Promise<Response>;
          try {
            pending = client.dispatch(...args);
          } finally {
            created.unsubscribe(watch);
          }
          if (phase.endsWith("before connect")) {
            assert.equal(connected, false);
            lapse();
          }
          return await pending;
        },
      });
      const { signal } = new AbortController();
      const session = await authorize(randomUUID(), signal);
      const input = parseInference(
        "/v1/responses",
        Buffer.from(JSON.stringify({ model: route.model })),
        false
      );
      assert.ok(input);
      const answer = await session.dispatch(input, {
        signal,
        write: () => assert.fail("Unexpected proxy output"),
      });
      const bytes = await closed.promise;
      assert.equal(connected, true);
      assert.equal(await holds(), 0);
      assert.equal(calls.filter((call) => call === "proxy").length, 1);
      if (phase === "lost reply") {
        assert.ok(bytes > 0);
        assert.equal(received, Buffer.from(input.body(route.model)).toString());
        assert.deepEqual(calls.slice(-2), ["interrupted", "interrupted"]);
        assert.equal(answer?.status, 502);
      } else {
        assert.equal(bytes, 0);
        // This proves that nothing was sent or charged. The recorded word is
        // today's, not a requirement: a pause is an outage, not quota demand.
        assert.deepEqual(calls.slice(-2), ["never_dispatched", "denied"]);
        assert.equal(answer?.status, 503);
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
);
