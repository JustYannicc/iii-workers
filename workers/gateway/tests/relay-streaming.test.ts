import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { ServerResponse } from "node:http";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";

import { test, vi } from "vitest";

import { relayHttp } from "../src/relay.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { framingOf } from "../src/upstream-request.ts";
import { SSE, listen, responseOf, setUp, until } from "./relay-fixtures.ts";

test("a WebSocket upgrade and its frames pass byte for byte", async () => {
  const { close, doorPort, facts, proxy } = await setUp(() => {});
  proxy.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: test\r\n\r\n"
    );
    // Echo every byte back.
    socket.pipe(socket);
    assert.equal(req.headers["session-id"], "s-1");
  });
  try {
    const client = connect(doorPort, "127.0.0.1");
    await once(client, "connect");
    client.write(
      "GET /v1/responses HTTP/1.1\r\nHost: door\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nsession-id: s-1\r\n\r\n"
    );
    let received = Buffer.alloc(0);
    client.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
    });
    await until("the switch", () => received.includes("\r\n\r\n"));
    const frame = Buffer.from([0x81, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f]);
    const afterHandshake = received.length;
    client.write(frame);
    await until(
      "the echoed frame",
      () => received.length >= afterHandshake + frame.length
    );
    assert.ok(received.subarray(0, 12).toString().startsWith("HTTP/1.1 101"));
    assert.deepEqual(received.subarray(afterHandshake), frame);
    client.destroy();
    await until("the socket's turn", () => facts.length === 1);
    assert.equal(facts[0]?.websocket, true);
    assert.match(facts[0]?.conversation ?? "", /^thread-[0-9a-f]{16}$/u);
  } finally {
    close();
  }
});

test("a compressed answer passes compressed, and its usage is still read", async () => {
  const body = gzipSync(SSE.join(""));
  const { close, doorPort, facts } = await setUp((_req, res) => {
    res.writeHead(200, {
      "content-encoding": "gzip",
      "content-type": "text/event-stream",
    });
    res.end(body);
  });
  try {
    const req = request({
      headers: { "accept-encoding": "gzip" },
      host: "127.0.0.1",
      method: "POST",
      path: "/v1/messages",
      port: doorPort,
    });
    req.end("{}");
    const res = await responseOf(req);
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    await once(res, "end");
    assert.deepEqual(Buffer.concat(chunks), body);
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.model, "claude-haiku-5-5");
    assert.deepEqual(facts[0]?.tokens, { cacheRead: 3, input: 12, output: 7 });
  } finally {
    close();
  }
});

test("an answer can wait past the idle limit for its first byte", async (context) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  const waiting = Promise.withResolvers<ServerResponse>();
  const recorded = Promise.withResolvers<TurnFacts>();
  const proxy = createServer((_req, res) => {
    waiting.resolve(res);
  });
  const proxyPort = await listen(proxy);
  const door = createServer((req, res) => {
    relayHttp(
      req,
      res,
      {
        connectMs: 2000,
        idleMs: 50,
        instance: "main",
        totalMs: 60_000,
        url: new URL(`http://127.0.0.1:${proxyPort}`),
      },
      framingOf(req),
      recorded.resolve
    );
  });
  const doorPort = await listen(door);
  try {
    const req = request({
      host: "127.0.0.1",
      method: "POST",
      path: "/v1/messages",
      port: doorPort,
    });
    const response = responseOf(req);
    req.end("{}");
    const upstream = await waiting.promise;
    // The proxy thinks for three idle limits before its first byte.
    vi.advanceTimersByTime(150);
    upstream.writeHead(200, { "content-type": "application/json" });
    upstream.end('{"model":"m","usage":{"input_tokens":1,"output_tokens":1}}');
    const res = await response;
    res.resume();
    await once(res, "end");
    assert.equal(res.statusCode, 200);
    const facts = await recorded.promise;
    assert.equal(facts.outcome, "completed");
  } finally {
    proxy.closeAllConnections();
    door.closeAllConnections();
    proxy.close();
    door.close();
  }
});

test("the caller's priority is recorded and not passed on; its conversation headers are", async () => {
  const { close, doorPort, facts, seen } = await setUp((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  try {
    const ask = async (priority: string) => {
      const req = request({
        headers: {
          "X-Session-ID": "conversation-1",
          "X-Signalbox-Priority": priority,
        },
        host: "127.0.0.1",
        method: "POST",
        path: "/v1/responses",
        port: doorPort,
      });
      req.end("{}");
      const res = await responseOf(req);
      res.resume();
      await once(res, "end");
    };
    await ask("High");
    await ask("urgent");
    await until("both turns' facts", () => facts.length === 2);
    for (const entry of seen) {
      const names = entry.headers
        .filter((_value, i) => i % 2 === 0)
        .map((name) => name.toLowerCase());
      assert.equal(names.includes("x-signalbox-priority"), false);
      assert.ok(entry.headers.includes("conversation-1"));
    }
    assert.equal(facts[0]?.priority, "high");
    // A word it does not know is not recorded.
    assert.equal(facts[1]?.priority, undefined);
    assert.equal(facts[0]?.conversation, facts[1]?.conversation);
    assert.match(facts[0]?.conversation ?? "", /^thread-/u);
  } finally {
    close();
  }
});
