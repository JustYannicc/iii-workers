import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { Server } from "node:http";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { inferenceKey } from "../src/inference-key.ts";
import { accessRoute } from "../src/team/identity.ts";

const listenOn = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  ).port;
};

const close = async (...servers: Server[]) => {
  await Promise.all(
    servers.map(async (server) => {
      if (!server.listening) {
        return;
      }
      server.close();
      await once(server, "close");
    })
  );
};

const body = JSON.stringify({});

const credentialAccepted = async (
  headers: Record<string, string | string[]>
) => {
  const server = createServer((req, res) => {
    res.writeHead(inferenceKey(req) === undefined ? 401 : 204);
    res.end();
  });
  const port = await listenOn(server);
  try {
    let statusCode: number | undefined;
    const outgoing = request({
      headers,
      host: "127.0.0.1",
      method: "GET",
      path: "/",
      port,
    });
    outgoing.once("response", (response) => {
      const { statusCode: status } = response;
      statusCode = status;
      response.resume();
    });
    outgoing.end();
    await once(outgoing, "close");
    return statusCode === 204;
  } finally {
    await close(server);
  }
};

test("inference credentials reject ambiguous headers and accept matching client headers", async () => {
  assert.equal(
    await credentialAccepted({
      authorization: "Bearer alpha",
      "x-api-key": "alpha",
    }),
    true
  );
  assert.equal(
    await credentialAccepted({ authorization: "Bearer alpha" }),
    true
  );
  assert.equal(await credentialAccepted({ "x-api-key": "alpha" }), true);
  assert.equal(
    await credentialAccepted({
      authorization: "Bearer alpha",
      "x-api-key": "beta",
    }),
    false
  );
  assert.equal(
    await credentialAccepted({
      authorization: ["Bearer alpha", "Bearer beta"],
    }),
    false
  );
  assert.equal(
    await credentialAccepted({ authorization: "Basic alpha" }),
    false
  );
});

type ToolAcceptor = NonNullable<Parameters<typeof accessRoute>[3]>;

const serveAccessRoute = (accessPort: number, acceptTools?: ToolAcceptor) => {
  const server = createServer((req, res) => {
    void accessRoute(req, res, accessPort, acceptTools);
  });
  return server;
};

test("access relay forwards only the approved JSON request to loopback", async () => {
  const receivedHeaders: Record<string, string[] | undefined> = {};
  let receivedPath = "";
  let receivedBody = "";
  const upstream = createServer((req, res) => {
    receivedPath = req.url ?? "";
    receivedHeaders.authorization = req.headersDistinct.authorization;
    receivedHeaders.cookie = req.headersDistinct.cookie;
    receivedHeaders.extra = req.headersDistinct["x-private-test"];
    req.setEncoding("utf-8");
    req.on("data", (chunk: string) => {
      receivedBody += chunk;
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"session":"fixture"}');
    });
  });
  const upstreamPort = await listenOn(upstream);
  const relay = serveAccessRoute(upstreamPort);
  const relayPort = await listenOn(relay);
  try {
    const response = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/keys/issue`,
      {
        body,
        headers: {
          authorization: "Bearer session-fixture",
          "content-type": "application/json",
          cookie: "sid=must-not-forward",
          "x-private-test": "must-not-forward",
        },
        method: "POST",
      }
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { session: "fixture" });
    assert.equal(receivedPath, "/access/v1/keys/issue");
    assert.deepEqual(receivedHeaders, {
      authorization: ["Bearer session-fixture"],
      cookie: undefined,
      extra: undefined,
    });
    assert.equal(receivedBody, body);
  } finally {
    await close(relay, upstream);
  }
});

test("access relay rejects paths with query strings and oversized request bodies", async () => {
  let upstreamCalls = 0;
  const upstream = createServer((_req, res) => {
    upstreamCalls += 1;
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  const upstreamPort = await listenOn(upstream);
  const relay = serveAccessRoute(upstreamPort);
  const relayPort = await listenOn(relay);
  try {
    const queryResponse = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/logout?next=https://example.com`,
      {
        body,
        headers: {
          authorization: "Bearer session-fixture",
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    assert.equal(queryResponse.status, 404);

    const largeResponse = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/logout`,
      {
        body: JSON.stringify({ value: "x".repeat(4096) }),
        headers: {
          authorization: "Bearer session-fixture",
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    assert.equal(largeResponse.status, 413);
    assert.equal(upstreamCalls, 0);
  } finally {
    await close(relay, upstream);
  }
});

test("tools intake verifies a tools key and returns no content on acceptance", async () => {
  let seenKey: string | undefined;
  let seenPayload: unknown;
  const decision = new EventTarget();
  const acceptTools: ToolAcceptor = async (key, payload) => {
    seenKey = key;
    seenPayload = payload;
    decision.dispatchEvent(new Event("called"));
    await once(decision, "accept");
    return true;
  };
  const relay = serveAccessRoute(41_001, acceptTools);
  const relayPort = await listenOn(relay);
  try {
    const called = once(decision, "called");
    const pending = fetch(`http://127.0.0.1:${relayPort}/access/v1/tools`, {
      body: JSON.stringify({ calls: [] }),
      headers: {
        authorization: "Bearer tools-fixture",
        "content-type": "application/json",
      },
      method: "POST",
    });
    await called;
    decision.dispatchEvent(new Event("accept"));
    const response = await pending;
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("content-length"), null);
    assert.equal(await response.text(), "");
    assert.equal(seenKey, "tools-fixture");
    assert.deepEqual(seenPayload, { calls: [] });
  } finally {
    await close(relay);
  }
});

test("tools intake refuses missing credentials and aborts a stalled verifier", async () => {
  let called = false;
  const relay = serveAccessRoute(41_001, async () => {
    called = true;
    await once(relay, "close");
    return true;
  });
  const relayPort = await listenOn(relay);
  try {
    const missing = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/tools`,
      {
        body: JSON.stringify({ calls: [] }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    assert.equal(missing.status, 401);
    assert.equal(called, false);

    const stalled = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/tools`,
      {
        body: JSON.stringify({ calls: [] }),
        headers: {
          authorization: "Bearer tools-fixture",
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    assert.equal(stalled.status, 503);
    assert.equal(called, true);
  } finally {
    await close(relay);
  }
});

test("access relay rejects upstream redirects and oversized replies", async () => {
  const upstream = createServer((req, res) => {
    if (req.url === "/access/v1/logout") {
      res.writeHead(302, { location: "http://127.0.0.1/private" }).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(`{"value":"${"x".repeat(16 * 1024)}"}`);
  });
  const upstreamPort = await listenOn(upstream);
  const relay = serveAccessRoute(upstreamPort);
  const relayPort = await listenOn(relay);
  try {
    const answers = await Promise.all(
      ["/access/v1/logout", "/access/v1/keys/rotate"].map(async (path) => {
        const response = await fetch(`http://127.0.0.1:${relayPort}${path}`, {
          body,
          headers: {
            authorization: "Bearer session-fixture",
            "content-type": "application/json",
          },
          method: "POST",
        });
        return {
          body: await response.json(),
          status: response.status,
        };
      })
    );
    for (const answer of answers) {
      assert.equal(answer.status, 502);
      assert.deepEqual(answer.body, { error: "access_unavailable" });
    }
  } finally {
    await close(relay, upstream);
  }
});

test("access relay stops waiting when the private service exceeds its deadline", async () => {
  const upstream = createServer(() => {});
  const upstreamPort = await listenOn(upstream);
  const relay = serveAccessRoute(upstreamPort);
  const relayPort = await listenOn(relay);
  try {
    const response = await fetch(
      `http://127.0.0.1:${relayPort}/access/v1/logout`,
      {
        body,
        headers: {
          authorization: "Bearer session-fixture",
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    assert.equal(response.status, 502);
  } finally {
    await close(relay, upstream);
  }
});
