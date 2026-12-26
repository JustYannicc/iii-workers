import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Duplex, duplexPair } from "node:stream";

import { test } from "vitest";

import { peerPolicy } from "../src/managed/access-limits.ts";
import { managedListener } from "../src/managed/door.ts";

const disconnect = "/pool/v1/accounts/disconnect";
const bearer = `Authorization: Bearer ${"a".repeat(43)}\r\n`;
const privateField = "X-PoOl-Claude-Fallback: private\r\n";
const post = (path = disconnect, auth = bearer, size = 2) =>
  `POST ${path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n${privateField}${auth}Content-Type: application/json\r\nContent-Length: ${size}\r\n\r\n{}`;

const reply = (status: number, body: Buffer, length = body.length) =>
  Buffer.concat([
    Buffer.from(
      `HTTP/1.1 ${status} Reply\r\nContent-Length: ${length}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nRetry-After: 1\r\n${privateField}Connection: close\r\n\r\n`
    ),
    body,
  ]);

// Node parses both HTTP messages. Neither end opens a listening port.
const listener = (response?: Buffer) => {
  const requests: string[] = [];
  const server = createServer();
  const target = {
    ready: async () => await Promise.resolve(true),
    connect: async () => {
      if (!response) {
        throw new Error("Peer unavailable");
      }
      let request = "";
      const wire: Duplex & { bytesWritten: number } = Object.assign(
        new Duplex({
          allowHalfOpen: false,
          read() {
            // The response starts when the writer receives the request.
          },
          write(chunk: Buffer, _encoding, done) {
            request += chunk.toString();
            wire.bytesWritten += chunk.length;
            done();
            if (
              request.endsWith("{}") ||
              (request.endsWith("\r\n\r\n") && request.startsWith("GET "))
            ) {
              requests.push(request);
              if (response.length > 0) {
                wire.push(response);
              }
              wire.push(null);
            }
          },
        }),
        { bytesWritten: 0 }
      );
      return await Promise.resolve(wire);
    },
    connectMs: 2000,
    idleMs: 5000,
    totalMs: 10_000,
  };
  managedListener(
    peerPolicy({}),
    () => target,
    () => {}
  )(server);
  const send = async (message: string) => {
    const [client, socket] = duplexPair();
    server.emit("connection", socket);
    const bytes: Buffer[] = [];
    try {
      client.write(message);
      for await (const chunk of client) {
        assert.ok(Buffer.isBuffer(chunk));
        bytes.push(chunk);
      }
    } finally {
      client.destroy();
      socket.destroy();
    }
    const data = Buffer.concat(bytes);
    const end = data.indexOf("\r\n\r\n");
    assert.ok(end > 0);
    return {
      head: data.subarray(0, end).toString("latin1"),
      body: data.subarray(end + 4),
    };
  };
  return { send, requests };
};

const local = (answer: { head: string; body: Buffer }, status: number) => {
  assert.ok(answer.head.startsWith(`HTTP/1.1 ${status} `), answer.head);
  assert.match(answer.head, /content-type: text\/plain/iu);
  assert.doesNotMatch(answer.head, /retry-after/iu);
  if (status === 502) {
    assert.match(answer.head, /x-should-retry: false/iu);
  }
  assert.doesNotMatch(answer.body.toString(), /[{}]/u);
};

test("local input, size and connection failures cannot confirm a writer refusal", async () => {
  const gate = listener();
  local(await gate.send(post(disconnect, "")), 400);
  local(await gate.send(post(disconnect, bearer, 4097)), 413);
  local(await gate.send(post()), 503);
  local(await gate.send(post(`${disconnect}?`)), 404);
  assert.deepEqual(gate.requests, []);
});

const checkForwarded = async (status: number, body: Buffer) => {
  const gate = listener(reply(status, body));
  const answer = await gate.send(post());
  assert.ok(answer.head.startsWith(`HTTP/1.1 ${status} `));
  assert.deepEqual(answer.body, body);
  assert.match(answer.head, /content-type: application\/json/iu);
  assert.match(answer.head, /cache-control: no-store/iu);
  assert.match(answer.head, /retry-after: 1/iu);
  assert.ok(
    answer.head.toLowerCase().includes(`content-length: ${body.length}`)
  );
  assert.equal(gate.requests.length, 1);
  assert.doesNotMatch(gate.requests.join("") + answer.head, /x-pool-/iu);
};

test("only complete writer replies carry the writer's status, bytes and public headers", async () => {
  await checkForwarded(200, Buffer.from(' { "state": "disconnecting" }\n'));
  await checkForwarded(204, Buffer.alloc(0));
  await checkForwarded(409, Buffer.from('{"error":"blocked"}'));
  await checkForwarded(503, Buffer.from('{"error":"managed_unavailable"}'));
  await checkForwarded(502, Buffer.from('{"error":"outcome_unknown"}'));
  await checkForwarded(502, Buffer.from([0, 255, 128]));
});

test("a short or oversized reply cannot turn a matching prefix into a refusal", async () => {
  const body = Buffer.from('{"error":"blocked"}');
  const cut = listener(reply(409, body, body.length + 1));
  local(await cut.send(post()), 502);
  assert.equal(cut.requests.length, 1);
  const large = listener(reply(409, Buffer.alloc(16_385)));
  local(await large.send(post()), 502);
  assert.equal(large.requests.length, 1);
  const closed = listener(
    Buffer.from(
      'HTTP/1.1 409 Reply\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"error":"blocked"}'
    )
  );
  local(await closed.send(post()), 502);
});

test("the complete writer 503 is never synthesized locally for policy or revocation", async () => {
  const body = Buffer.from('{"error":"managed_unavailable"}');
  const check = async (path: string) => {
    const input = post(path);
    const gate = listener(reply(503, body));
    const forwarded = await gate.send(input);
    assert.match(forwarded.head, /^HTTP\/1\.1 503 /u);
    assert.match(forwarded.head, /retry-after: 1/iu);
    assert.deepEqual(forwarded.body, body);
    local(await listener().send(input), 503);
    local(await listener(Buffer.alloc(0)).send(input), 502);
    local(await listener(reply(503, body, body.length + 1)).send(input), 502);
  };
  await check("/pool/v1/models/set-enabled");
  await check("/access/v1/keys/revoke");
});

test("a local rate limit differs from a writer rate limit", async () => {
  const body = Buffer.from('{"error":"rate_limited"}');
  const gate = listener(reply(429, body));
  const start = post("/access/v1/device/start", "");
  const answers = await Promise.all([
    gate.send(start),
    gate.send(start),
    gate.send(start),
  ]);
  for (const answer of answers) {
    assert.deepEqual(answer.body, body);
  }
  local(await gate.send(start), 429);
  assert.equal(gate.requests.length, 3);
});

test("only a poll refused before forwarding gets the local backoff marker", async () => {
  const request = post("/access/v1/device/poll", "");
  const body = Buffer.from('{"error":"slow_down"}');
  const gate = listener(reply(400, body));
  const poll = async () => {
    const answer = await gate.send(request);
    assert.deepEqual(answer.body, body);
  };
  await Promise.all([poll(), poll(), poll(), poll()]);
  await poll();
  const limited = await gate.send(request);
  assert.match(limited.head, /^HTTP\/1\.1 400 /u);
  assert.equal(
    limited.body.toString(),
    '{"source":"gateway","error":"slow_down"}'
  );
  assert.equal(gate.requests.length, 5);
  const lost = listener(Buffer.alloc(0));
  local(await lost.send(request), 502);
  assert.equal(lost.requests.length, 1);
});

const discovery = `GET /v1/models HTTP/1.1\r\nHost: test\r\n${privateField}Connection: close\r\n\r\n`;
const handshake = `GET /v1/responses HTTP/1.1\r\nHost: test\r\n${privateField}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;

const checkLostReply = async (request: string, ending: string) => {
  const offline = listener();
  const refused = await offline.send(request);
  assert.match(refused.head, /^HTTP\/1\.1 503 /u);
  assert.match(refused.head, /\r\nretry-after: 5\r\n/iu);
  assert.equal(
    refused.body.toString(),
    '{"error":{"code":"managed_unavailable"}}'
  );
  assert.equal(offline.requests.length, 0);

  const lost = listener(Buffer.alloc(0));
  const answer = await lost.send(request);
  assert.equal(lost.requests.length, 1);
  assert.equal(lost.requests[0]?.endsWith(ending), true);
  assert.match(answer.head, /^HTTP\/1\.1 502 /u);
  assert.doesNotMatch(answer.head, /retry-after/iu);
  assert.match(answer.head, /x-should-retry: false/iu);
  assert.match(answer.head, /content-type: text\/plain/iu);
  assert.equal(
    answer.body.toString(),
    "Gateway could not confirm the outcome."
  );
};

test("a lost model POST reply cannot invite a second turn", async () => {
  await checkLostReply(post("/v1/responses", ""), "\r\n\r\n{}");
});

test("a lost discovery reply cannot invite another key validation", async () => {
  await checkLostReply(discovery, "\r\n\r\n");
});

test("a lost handshake cannot invite another key validation or send a turn", async () => {
  await checkLostReply(`${handshake}early data`, "\r\n\r\n");
});

test("identity outages preserve 503, retry and body on HTTP and WebSocket without private headers", async () => {
  const body = Buffer.from(
    '{"error":{"code":"unavailable","message":"unavailable"}}'
  );
  const check = async (message: string) => {
    const gate = listener(reply(503, body));
    const answer = await gate.send(message);
    assert.match(answer.head, /^HTTP\/1\.1 503 /u);
    assert.match(answer.head, /retry-after: 1/iu);
    assert.doesNotMatch(answer.head, /x-should-retry/iu);
    assert.deepEqual(answer.body, body);
    assert.equal(gate.requests.length, 1);
    assert.doesNotMatch(gate.requests.join("") + answer.head, /x-pool-/iu);
  };
  await check(post("/v1/responses", ""));
  await check(discovery);
  await check(handshake);
});
