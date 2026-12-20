import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

import { Effect, Layer } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { frontDoorLayer, frontDoorWith } from "../src/front-door.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";

/** Waits until the socket has closed, however it closed, even before this was asked. */
const closed = async (socket: Socket) => {
  await Effect.runPromise(
    waitFor("the connection to close", () => socket.destroyed)
  );
};

const KEY =
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n";
const SMUGGLED =
  "GET /v0/management/config HTTP/1.1\r\nHost: proxy\r\nX-Fixture: smuggled\r\n\r\n";

/**
 * Bytes written to the door at once, and everything it answers until it closes the connection.
 * `after`, when given, is written once the door's first answer has arrived.
 */
const exchange = async (port: number, first: string, after?: string) => {
  const client = connect(port, "127.0.0.1");
  const data: Buffer[] = [];
  let answered = false;
  client.on("data", (chunk: Buffer) => {
    data.push(chunk);
    if (!answered && after !== undefined) {
      answered = true;
      client.write(after);
    }
  });
  client.on("error", () => {
    // The door may have closed before `after` was written: that is the point.
  });
  client.write(first);
  await closed(client);
  return Buffer.concat(data).toString();
};

/**
 * A stand-in for the proxy: a WebSocket handshake with the right key is switched and echoed; any
 * other is answered 401 and, as gin does, the connection is kept open, so whatever comes after on
 * it would be read as a new request. Every byte that arrives after a refused handshake is kept.
 */
const standIn = () => {
  const after: string[] = [];
  const handshakes: string[] = [];
  const server = createServer((_req, res) => {
    res.writeHead(200).end();
  });
  const upgrades = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {
      // The door ends a refused handshake's connection: a reset here is expected.
    });
    handshakes.push(`${req.headers.upgrade} ${req.headers.authorization}`);
    if (req.headers.authorization === "Bearer good") {
      upgrades.handleUpgrade(req, socket, head, (ws) => {
        ws.on("message", (data, binary) => {
          ws.send(data, { binary });
        });
      });
      return;
    }
    const status =
      req.url === "/v1/responses?status=426"
        ? "426 Upgrade Required"
        : "401 Unauthorized";
    socket.write(
      `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: 15\r\n\r\n{"error":"key"}`
    );
    socket.on("data", (chunk: Buffer) => {
      after.push(chunk.toString());
    });
  });
  return { after, handshakes, server };
};

test("a request smuggled behind an upgrade never reaches the proxy, and a refused handshake ends the connection", async () => {
  const { after, handshakes, server } = standIn();
  const proxyPort = await listenOn(server);
  const port = await freePort();
  const worker = frontDoorLayer.pipe(
    Layer.provide(doorBeside(port, proxyPort))
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* smuggle() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to listen",
          Effect.promise(async () => {
            const answer = await exchange(
              port,
              "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
            ).catch(() => "");
            return answer.startsWith("HTTP/1.1 200");
          })
        );
        // Not a WebSocket handshake: refused by the door, nothing opened to the proxy.
        const other = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              `GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: anything\r\n\r\n${SMUGGLED}`
            )
        );
        assert.match(other, /^HTTP\/1\.1 400 /u);
        const post = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              `POST /v1/responses HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${KEY}Content-Length: 0\r\n\r\n${SMUGGLED}`
            )
        );
        assert.match(post, /^HTTP\/1\.1 400 /u);
        for (const path of [
          "/v1/models",
          "/v1/responses/compact",
          "/v1beta/models",
        ]) {
          const rejected = yield* Effect.promise(
            async () =>
              await exchange(
                port,
                `GET ${path} HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${KEY}\r\n`
              )
          );
          assert.match(rejected, /^HTTP\/1\.1 400 /u);
        }
        assert.deepEqual(handshakes, []);
        // A WebSocket handshake without a key, the smuggled request in the same write: the proxy's
        // 401 comes back with Connection: close, the connection ends, and the request never left.
        const sameWrite = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              `GET /v1/responses HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${KEY}\r\n${SMUGGLED}`
            )
        );
        assert.match(sameWrite, /^HTTP\/1\.1 401 /u);
        assert.match(sameWrite, /\r\nConnection: close\r\n/u);
        assert.match(sameWrite, /\{"error":"key"\}$/u);
        // The same, the smuggled request sent once the 401 has arrived.
        const afterAnswer = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              `GET /v1/responses HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${KEY}\r\n`,
              SMUGGLED
            )
        );
        assert.match(afterAnswer, /^HTTP\/1\.1 401 /u);
        // A 426 from the proxy ends it the same way.
        const required = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              `GET /v1/responses?status=426 HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${KEY}\r\n${SMUGGLED}`
            )
        );
        assert.match(required, /^HTTP\/1\.1 426 /u);
        assert.equal(handshakes.length, 3);
        assert.deepEqual(after, []);
        // With the right key the handshake switches and frames pass both ways.
        const echoed = yield* Effect.promise(async () => {
          const client = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
            headers: { authorization: "Bearer good" },
          });
          await once(client, "open");
          client.send('{"type":"echo"}');
          const message: unknown[] = await once(client, "message");
          const [data] = message;
          client.close();
          await once(client, "close");
          assert.ok(Buffer.isBuffer(data));
          return data.toString();
        });
        assert.equal(echoed, '{"type":"echo"}');
      }).pipe(Effect.scoped)
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the front door ends a request whose headers do not arrive in time, and holds a bounded number of connections", async () => {
  const proxy = createServer((_req, res) => {
    res.writeHead(200).end();
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = frontDoorWith(200, {
    checkEveryMs: 50,
    headersMs: 300,
    maxConnections: 2,
    requestMs: 600,
  }).pipe(Layer.provide(doorBeside(port, proxyPort)));
  const halfSent = () => {
    const client = connect(port, "127.0.0.1");
    client.on("error", () => {
      // Ended by the door: expected.
    });
    client.write("GET /v1/models HTTP/1.1\r\nHost: door\r\n");
    // Read what the door answers (its 408), so its close is seen.
    client.resume();
    return client;
  };
  try {
    await Effect.runPromise(
      Effect.gen(function* bounds() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to listen",
          Effect.promise(async () => {
            const answer = await exchange(
              port,
              "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
            ).catch(() => "");
            return answer.startsWith("HTTP/1.1 200");
          })
        );
        // Two connections held open with half a request each: a third is not taken.
        const first = halfSent();
        const second = halfSent();
        yield* waitFor(
          "both held connections open",
          () => !(first.connecting || second.connecting)
        );
        const third = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
            ).catch(() => "refused")
        );
        assert.ok(!third.startsWith("HTTP/1.1 200"), third);
        // The half-sent requests are ended by the door once their headers are late.
        yield* Effect.promise(async () => {
          await Promise.all([closed(first), closed(second)]);
        });
      }).pipe(Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});

test("a body the caller frames so the proxy would read it as a second request is refused or sent framed by the front door", async () => {
  const seen: { body: string; port: number; url: string }[] = [];
  const proxy = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      seen.push({
        body: Buffer.concat(chunks).toString(),
        port: req.socket.remotePort ?? 0,
        url: req.url ?? "",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = frontDoorLayer.pipe(
    Layer.provide(doorBeside(port, proxyPort))
  );
  const length = Buffer.byteLength(SMUGGLED);
  const framed = (method: string, path: string, headers: string) =>
    `${method} ${path} HTTP/1.1\r\nHost: door\r\nConnection: content-length\r\n${headers}\r\n${SMUGGLED}`;
  try {
    await Effect.runPromise(
      Effect.gen(function* framing() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to listen",
          Effect.promise(async () => {
            const answer = await exchange(
              port,
              "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
            ).catch(() => "");
            return answer.startsWith("HTTP/1.1 200");
          })
        );
        // A body on a method that carries none: the front door's own refusal, nothing relayed.
        for (const [method, status] of [
          ["GET", 400],
          ["DELETE", 405],
          ["OPTIONS", 405],
          ["HEAD", 405],
        ] as const) {
          const answer = yield* Effect.promise(
            async () =>
              await exchange(
                port,
                framed(method, "/v1/models", `Content-Length: ${length}\r\n`)
              )
          );
          assert.match(
            answer,
            new RegExp(`^HTTP/1\\.1 ${status} `, "u"),
            method
          );
        }
        // Framing two ways at once is refused (by Node's parser or the front door).
        const both = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              framed(
                "POST",
                "/v1/messages",
                `Content-Length: ${length}\r\nTransfer-Encoding: chunked\r\n`
              )
            )
        );
        assert.match(both, /^HTTP\/1\.1 400 /u);
        // A POST whose body looks like a request: it goes on as that POST's body, framed by the
        // front door, and the proxy reads no second request.
        const posted = yield* Effect.promise(
          async () =>
            await exchange(
              port,
              framed("POST", "/v1/messages", `Content-Length: ${length}\r\n`)
            )
        );
        assert.match(posted, /^HTTP\/1\.1 200 /u);
        assert.ok(
          seen.every((request) => !request.url.startsWith("/v0/")),
          seen.map((request) => request.url).join(", ")
        );
        assert.deepEqual(
          seen.filter((request) => request.url === "/v1/messages"),
          [
            {
              body: SMUGGLED,
              port: seen.find((request) => request.url === "/v1/messages")
                ?.port,
              url: "/v1/messages",
            },
          ]
        );
        // Every request reached the proxy on a connection of its own.
        assert.equal(
          new Set(seen.map((request) => request.port)).size,
          seen.length
        );
      }).pipe(Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});
