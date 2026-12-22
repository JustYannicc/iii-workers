import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";

import { test } from "vitest";

import { relayHttp } from "../src/relay.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { framingOf } from "../src/upstream-request.ts";
import { SSE, listen, responseOf, setUp, until } from "./relay-fixtures.ts";

const KEY = "client-key-that-must-not-leak";
const PROMPT = "a prompt marker that must not leak";

test("relays a stream piece by piece, the same bytes both ways, and records model and tokens only", async () => {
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
    assert.equal(fact?.upstreamSent, true);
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

// The team sidecar serves only a request that names its account, provider and
// model in private headers. The personal relay never sends those names, and
// gives no meaning to the sidecar's refusal header.
test("the personal relay never addresses a team account or acts on its refusal", async () => {
  const answer = '{"error":"an answer to pass on unchanged"}';
  const { close, doorPort, seen } = await setUp((_req, res) => {
    res.writeHead(503, { "retry-after": "7", "x-pool-refusal": "quota" });
    res.end(answer);
  });
  try {
    const req = request({
      headers: {
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
        "x-pool-account": "one",
        "x-pool-claude-fallback": "a".repeat(64),
        "x-pool-model": "claude-haiku-5-5",
        "x-pool-provider": "claude",
      },
      host: "127.0.0.1",
      method: "POST",
      path: "/v1/messages",
      port: doorPort,
    });
    req.end('{"model":"claude-haiku-5-5"}');
    const res = await responseOf(req);
    let received = "";
    res.on("data", (chunk: Buffer) => {
      received += chunk.toString();
    });
    await once(res, "end");
    assert.equal(seen.length, 1);
    const names = seen[0]?.headers.filter((_h, i) => i % 2 === 0) ?? [];
    assert.ok(names.includes("content-type"));
    assert.ok(!names.some((name) => name.toLowerCase().startsWith("x-pool-")));
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["retry-after"], "7");
    assert.equal(received, answer);
  } finally {
    close();
  }
});

test("a caller that hangs up closes the request to the proxy", async () => {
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

test("a proxy that cannot be reached is a 502 and an upstream-failed turn", async () => {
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
      framingOf(req),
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
    assert.equal(facts[0]?.upstreamSent, false);
  } finally {
    door.close();
  }
});

test("a request sent before the proxy hangs up records dispatch even with no response", async () => {
  const { close, doorPort, facts } = await setUp((_req, res) => {
    res.destroy();
  });
  try {
    const req = request({
      host: "127.0.0.1",
      port: doorPort,
      method: "POST",
      path: "/v1/responses",
    });
    req.end("{}");
    const res = await responseOf(req);
    res.resume();
    assert.equal(res.statusCode, 502);
    await until("the failed turn", () => facts.length === 1);
    assert.equal(facts[0]?.outcome, "upstream-failed");
    assert.equal(facts[0]?.upstreamSent, true);
    assert.equal(facts[0]?.status, undefined);
  } finally {
    close();
  }
});
