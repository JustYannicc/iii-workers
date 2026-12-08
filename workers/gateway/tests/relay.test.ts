import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage, request } from "node:http";
import type { ClientRequest, Server, ServerResponse } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { Effect } from "effect";
import { waitFor } from "iii-effect";

import { relayHttp, relayUpgrade } from "../src/relay.ts";
import type { TurnFacts } from "../src/turn-contract.ts";

const KEY = "client-key-that-must-not-leak";
const PROMPT = "a prompt marker that must not leak";

const until = async (what: string, done: () => boolean) => {
  await Effect.runPromise(waitFor(what, done));
};

/** The answer to `req`, once it starts. */
const responseOf = async (req: ClientRequest) => {
  const answers: unknown[] = await once(req, "response");
  const [res] = answers;
  assert.ok(res instanceof IncomingMessage);
  return res;
};

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
};

/** A fake proxy and a front door in front of it; `answer` plays the proxy. */
const setUp = async (
  answer: (req: IncomingMessage, res: ServerResponse, body: string) => void
) => {
  const facts: TurnFacts[] = [];
  const seen: { headers: string[]; body: string; closed: boolean }[] = [];
  const proxy = createServer((req, res) => {
    const entry = { body: "", closed: false, headers: req.rawHeaders };
    seen.push(entry);
    req.on("data", (chunk: Buffer) => {
      entry.body += chunk.toString();
    });
    res.on("close", () => {
      entry.closed = true;
    });
    req.on("end", () => {
      answer(req, res, entry.body);
    });
  });
  const proxyPort = await listen(proxy);
  const target = {
    connectMs: 2000,
    idleMs: 10_000,
    instance: "main",
    totalMs: 60_000,
    url: new URL(`http://127.0.0.1:${proxyPort}`),
  };
  const door = createServer((req, res) => {
    relayHttp(req, res, target, (f) => {
      facts.push(f);
    });
  });
  door.on("upgrade", (req, socket, head) => {
    relayUpgrade(req, socket, head, target, (f) => {
      facts.push(f);
    });
  });
  const doorPort = await listen(door);
  const close = () => {
    proxy.closeAllConnections();
    door.closeAllConnections();
    proxy.close();
    door.close();
  };
  return { close, doorPort, facts, proxy, seen };
};

const SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":12,"cache_read_input_tokens":3,"output_tokens":1}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\n',
];

await test("relays a stream piece by piece, the same bytes both ways, and records model and tokens only", async () => {
  let clientGotFirst = false;
  const { close, doorPort, facts, seen } = await setUp((_req, res) => {
    res.writeHead(200, [
      "content-type",
      "text/event-stream",
      "x-cpa-trace-id",
      "proxy-trace-1",
      "x-repeated",
      "a",
      "x-repeated",
      "b",
    ]);
    res.write(SSE[0]);
    // The rest only once the client has the first piece: a stream, not a buffered body.
    void (async () => {
      await until("the client to get the first piece", () => clientGotFirst);
      res.write(SSE[1]);
      res.end(SSE[2]);
    })();
  });
  try {
    const body = JSON.stringify({
      messages: [{ content: PROMPT, role: "user" }],
      model: "claude-haiku-5-5",
    });
    const req = request({
      headers: {
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
        "user-agent": "test-tool/1.0 (x)",
      },
      host: "127.0.0.1",
      method: "POST",
      path: "/v1/messages?beta=true",
      port: doorPort,
    });
    req.end(body);
    const res = await responseOf(req);
    let received = "";
    res.on("data", (chunk: Buffer) => {
      received += chunk.toString();
      clientGotFirst = true;
    });
    await once(res, "end");
    assert.equal(received, SSE.join(""));
    assert.deepEqual(
      res.rawHeaders.filter(
        (_h, i, all) => all[i - 1]?.toLowerCase() === "x-repeated"
      ),
      ["a", "b"]
    );
    // The proxy got the body and the caller's key unchanged.
    assert.equal(seen[0]?.body, body);
    assert.ok(seen[0]?.headers.includes(`Bearer ${KEY}`));
    await until("the turn's facts", () => facts.length === 1);
    const [fact] = facts;
    assert.equal(fact?.outcome, "completed");
    assert.equal(fact?.model, "claude-haiku-5-5");
    assert.deepEqual(fact?.tokens, { cacheRead: 3, input: 12, output: 7 });
    assert.equal(fact?.path, "/v1/messages");
    assert.equal(fact?.proxyTrace, "proxy-trace-1");
    assert.equal(fact?.streamed, true);
    assert.equal(fact?.tool, "test-tool/1.0");
    assert.match(fact?.client ?? "", /^key-[0-9a-f]{6}$/u);
    const text = JSON.stringify(facts);
    assert.equal(text.includes(KEY), false);
    assert.equal(text.includes(PROMPT), false);
    assert.equal(text.includes("hello"), false);
  } finally {
    close();
  }
});

await test("a caller that hangs up closes the request to the proxy", async () => {
  const { close, doorPort, facts, seen } = await setUp((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(SSE[0]);
    // Never ends by itself.
  });
  try {
    const req = request({
      host: "127.0.0.1",
      method: "POST",
      path: "/v1/messages",
      port: doorPort,
    });
    req.end("{}");
    const res = await responseOf(req);
    await once(res, "data");
    req.destroy();
    await until("the proxy's request closed", () => seen[0]?.closed === true);
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "client-gone");
  } finally {
    close();
  }
});

await test("a proxy that cannot be reached is a 502 and an upstream-failed turn", async () => {
  const facts: TurnFacts[] = [];
  const unused = createServer();
  const port = await listen(unused);
  unused.close();
  const door = createServer((req, res) => {
    relayHttp(
      req,
      res,
      {
        connectMs: 2000,
        idleMs: 10_000,
        instance: "main",
        totalMs: 60_000,
        url: new URL(`http://127.0.0.1:${port}`),
      },
      (f) => {
        facts.push(f);
      }
    );
  });
  const doorPort = await listen(door);
  try {
    const req = request({
      host: "127.0.0.1",
      path: "/v1/models",
      port: doorPort,
    });
    req.end();
    const res = await responseOf(req);
    res.resume();
    assert.equal(res.statusCode, 502);
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "upstream-failed");
  } finally {
    door.close();
  }
});

await test("a WebSocket upgrade and its frames pass byte for byte", async () => {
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
      "GET /v1/responses HTTP/1.1\r\nHost: door\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGVzdA==\r\nSec-WebSocket-Version: 13\r\nsession-id: s-1\r\n\r\n"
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

await test("a compressed answer passes compressed, and its usage is still read", async () => {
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

await test("an answer whose first byte comes later than the idle limit is not cut", async () => {
  const facts: TurnFacts[] = [];
  const proxy = createServer((_req, res) => {
    const asked = performance.now();
    // The proxy thinks for three idle limits before its first byte.
    void (async () => {
      await until(
        "three idle limits to pass",
        () => performance.now() - asked > 150
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"model":"m","usage":{"input_tokens":1,"output_tokens":1}}');
    })();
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
      (f) => {
        facts.push(f);
      }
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
    req.end("{}");
    const res = await responseOf(req);
    res.resume();
    await once(res, "end");
    assert.equal(res.statusCode, 200);
    await until("the turn's facts", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "completed");
  } finally {
    proxy.closeAllConnections();
    door.closeAllConnections();
    proxy.close();
    door.close();
  }
});
