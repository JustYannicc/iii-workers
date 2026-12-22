import assert from "node:assert/strict";
import { once } from "node:events";

import { Schema } from "effect";
import { WebSocket, WebSocketServer } from "ws";

import { bodyLimit } from "../src/request-body.ts";
import type { fixture } from "./request-budget-fixture.ts";

// Only the test owns a socket. ws delivers a complete message, including
// when the client splits one create across several frames.
export const loopback = async (f: ReturnType<typeof fixture>) => {
  const host = "127.0.0.1";
  const server = new WebSocketServer({ host, port: 0, maxPayload: bodyLimit });
  server.on("connection", (socket, upgrade) => {
    const stop = new AbortController();
    socket.once("close", () => {
      stop.abort();
    });
    socket.on("message", (body, binary) => {
      assert.ok(Buffer.isBuffer(body));
      f.run(
        {
          method: upgrade.method ?? "",
          target: upgrade.url ?? "",
          transport: binary ? "binary" : "text",
          body,
        },
        stop.signal
      )
        .then((result) => {
          if (!stop.signal.aborted) {
            socket.send(result.kind);
          }
          return result;
        })
        .catch(() => {
          socket.terminate();
        });
    });
  });
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  );
  const connect = async () => {
    const socket = new WebSocket(`ws://${host}:${address.port}/v1/responses`);
    await once(socket, "open");
    const exchange = async (body: Buffer, binary = false) => {
      const answer = once(socket, "message");
      socket.send(body.subarray(0, 10), { binary, fin: false });
      socket.send(body.subarray(10), { binary, fin: true });
      const received: unknown[] = await answer;
      const [result] = received;
      assert.ok(Buffer.isBuffer(result));
      return result.toString();
    };
    return { socket, exchange };
  };
  const close = async () => {
    for (const client of server.clients) {
      client.terminate();
    }
    const closed = once(server, "close");
    server.close();
    await closed;
  };
  return { connect, close };
};
