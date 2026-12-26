import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";

import { test, vi } from "vitest";

import { bodyLimit } from "../src/request-body.ts";
import { fixture } from "./managed-fixture.ts";

const handshake = (path: string) =>
  `GET ${path} HTTP/1.1\r\nHost: test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;

test("an upgrade passes both heads and raw bytes only after the worker switches", async () => {
  const worker = createServer();
  const seen: string[] = [];
  worker.on("upgrade", (req, socket, head) => {
    seen.push(req.url ?? "", head.toString());
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nfirst:"
    );
    socket.once("data", (chunk: Buffer) => {
      socket.end(chunk);
    });
  });
  const gate = await fixture(worker);
  const result = await gate.raw(`${handshake("/v1/responses")}opaque`);
  assert.match(result, /^HTTP\/1\.1 101 /u);
  assert.ok(result.endsWith("first:opaque"));
  assert.deepEqual(seen, ["/v1/responses", ""]);
  assert.equal(gate.attempts, 1);
});

test("upgrade refusals use the same route and readiness gates", async () => {
  const gate = await fixture(createServer());
  gate.state.ready = false;
  const [reserved, control, refused] = await Promise.all([
    gate.raw(handshake("/v1/iii/limits")),
    gate.raw(handshake("/access/v1/device/start")),
    gate.raw(handshake("/v1/responses")),
  ]);
  assert.match(reserved, /^HTTP\/1\.1 404 /u);
  assert.match(control, /^HTTP\/1\.1 404 /u);
  assert.match(refused, /^HTTP\/1\.1 503 /u);
  assert.match(refused, /\r\nRetry-After: 5\r\n/u);
  assert.ok(refused.endsWith('{"error":{"code":"managed_unavailable"}}'));
  assert.equal(gate.attempts, 0);
});

test("a worker that closes before the first byte leaves the request safe to repeat", async () => {
  const worker = createServer();
  const received = Promise.withResolvers<number>();
  worker.on("connection", (socket) => {
    socket.once("close", () => {
      received.resolve(socket.bytesRead);
    });
    socket.end();
  });
  const gate = await fixture(worker);
  // Without its body the request is not sent on yet.
  const answer = await gate.raw(
    "POST /v1/responses HTTP/1.1\r\nHost: test\r\nContent-Length: 2\r\n\r\n"
  );
  assert.match(answer, /^HTTP\/1\.1 503 /u);
  assert.match(answer, /\r\nretry-after: 5\r\n/iu);
  assert.ok(answer.endsWith('{"error":{"code":"managed_unavailable"}}'));
  assert.equal(await received.promise, 0);
  assert.equal(gate.attempts, 1);
});

test("HTTP streams the first chunk before the second and cuts a broken reply", async () => {
  const workerReply = Promise.withResolvers<() => void>();
  const gate = await fixture(
    createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("first");
      workerReply.resolve(() => {
        res.destroy();
      });
    })
  );
  const answer = await gate.get("/v1/responses");
  assert.ok(answer.body);
  const reader = answer.body.getReader();
  const first = await reader.read();
  assert.deepEqual(first.value, new TextEncoder().encode("first"));
  const cut = await workerReply.promise;
  cut();
  await assert.rejects(reader.read());
  assert.equal(gate.attempts, 1);
});

test("model requests preserve streamed framing and remove connection-specific headers", async () => {
  const gate = await fixture(
    createServer((req, res) => {
      res.writeHead(200, { "content-length": "4" });
      res.end(
        req.headers["x-drop"] === undefined &&
          req.headers["transfer-encoding"] === "chunked"
          ? "pass"
          : "fail"
      );
    })
  );
  const answer = await gate.raw(
    "POST /v1/responses HTTP/1.1\r\nHost: test\r\nConnection: close, X-Drop\r\nX-Drop: hidden\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n"
  );
  assert.ok(answer.endsWith("pass"), answer);
});

test("a stalled WebSocket handshake expires on the connect deadline", async (context) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  const worker = createServer();
  const waiting = once(worker, "upgrade");
  const gate = await fixture(worker);
  const answer = gate.raw(handshake("/v1/responses"));
  await waiting;
  vi.advanceTimersByTime(2000);
  const result = await answer;
  assert.match(result, /^HTTP\/1\.1 502 /u);
  assert.doesNotMatch(result, /retry-after/iu);
  assert.match(result, /x-should-retry: false/iu);
  assert.equal(gate.attempts, 1);
});

test("a streamed model body over the limit cuts both sides without a retry response", async () => {
  const ended = Promise.withResolvers<boolean>();
  let bytes = 0;
  const gate = await fixture(
    createServer((req, res) => {
      req.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
      });
      req.once("close", () => {
        ended.resolve(req.complete);
      });
      req.once("error", () => {
        res.destroy();
      });
    })
  );
  const outgoing = request({
    host: "127.0.0.1",
    port: gate.port,
    method: "POST",
    path: "/v1/responses",
    headers: { "transfer-encoding": "chunked" },
  });
  const result = once(outgoing, "response");
  outgoing.write(Buffer.alloc(bodyLimit));
  outgoing.end("x");
  await assert.rejects(result);
  assert.equal(await ended.promise, false);
  assert.ok(bytes <= bodyLimit);
  assert.equal(gate.attempts, 1);
});
