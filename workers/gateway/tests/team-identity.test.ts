import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { Server } from "node:http";

import { AccessExchangeError } from "access/client";
import * as Schema from "effect/Schema";
import { test } from "vitest";

import {
  accessRoute,
  inferenceKey,
  boundAccessRoute,
} from "../src/team/identity.ts";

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

test("managed Access uses only the bound exchange and refuses unknown routes", async () => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    void boundAccessRoute(req, res, async (path, bytes, session) => {
      calls.push(path);
      assert.equal(session, "x".repeat(43));
      assert.equal(Buffer.from(bytes).toString(), body);
      if (path === "/access/v1/logout") {
        return new Response("malformed");
      }
      return await Promise.reject(new AccessExchangeError("outcome_unknown"));
    });
  });
  const port = await listenOn(server);
  try {
    const post = async (path: string, extra: Record<string, string> = {}) => {
      const { promise, resolve, reject } = Promise.withResolvers<{
        status: number | undefined;
        body: string;
      }>();
      const outgoing = request(
        {
          host: "127.0.0.1",
          port,
          path: `/access/v1/${path}`,
          method: "POST",
          headers: {
            authorization: `Bearer ${"x".repeat(43)}`,
            "content-type": "application/json",
            ...extra,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (data: Buffer) => {
            chunks.push(data);
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString(),
            });
          });
        }
      );
      outgoing.on("error", reject);
      outgoing.end(body);
      return await promise;
    };
    const response = await post("keys/rotate");
    assert.equal(response.status, 502);
    assert.deepEqual(JSON.parse(response.body), { error: "outcome_unknown" });
    await Promise.all(
      [
        "origin",
        "cookie",
        "sec-fetch-site",
        "x-api-key",
        "content-encoding",
      ].map(async (name) => {
        const bad = await post("keys/rotate", { [name]: "invalid" });
        assert.equal(bad.status, 400);
      })
    );
    await Promise.all(
      ["keys/list", "keys/revoke"].map(async (path) => {
        const unknown = await post(path);
        assert.equal(unknown.status, 404);
      })
    );
    const tools = await post("tools");
    assert.equal(tools.status, 503);
    assert.deepEqual(JSON.parse(tools.body), { error: "tools_unavailable" });
    const malformed = await post("logout");
    assert.deepEqual(malformed, response);
    assert.deepEqual(calls, ["/access/v1/keys/rotate", "/access/v1/logout"]);
  } finally {
    await close(server);
  }
});

test("Node fetch can relay a device sign-in but a browser site is refused", async () => {
  let calls = 0;
  const server = createServer((req, res) => {
    void boundAccessRoute(req, res, async () => {
      calls += 1;
      return await Promise.resolve(Response.json({ pending: true }));
    });
  });
  const port = await listenOn(server);
  try {
    const url = `http://127.0.0.1:${port}/access/v1/device/start`;
    const send = async (headers: Record<string, string>) =>
      await fetch(url, {
        method: "POST",
        body,
        headers: { "content-type": "application/json", ...headers },
      });
    const node = await send({});
    assert.equal(node.status, 200);
    await node.text();
    const browser = await send({ "sec-fetch-site": "same-origin" });
    assert.equal(browser.status, 400);
    await browser.text();
    assert.equal(calls, 1);
  } finally {
    await close(server);
  }
});

test("both administrator sign-in steps use the bound exchange without a bearer and keys preserve Access refusal", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    void boundAccessRoute(req, res, async (path, _bytes, session) => {
      seen.push(path);
      if (path.startsWith("/access/v1/admin/")) {
        assert.equal(session, undefined);
        return await Promise.resolve(Response.json({ accepted: true }));
      }
      assert.equal(session, "s".repeat(43));
      return Response.json({ error: "access_denied" }, { status: 401 });
    });
  });
  const port = await listenOn(server);
  try {
    const send = async (path: string, withBearer: boolean) => {
      const headers = new Headers({ "content-type": "application/json" });
      if (withBearer) {
        headers.set("authorization", `Bearer ${"s".repeat(43)}`);
      }
      return await fetch(`http://127.0.0.1:${port}/access/v1/${path}`, {
        method: "POST",
        body,
        headers,
      });
    };
    await Promise.all(
      ["admin/start", "admin/complete"].map(async (path) => {
        const valid = await send(path, false);
        assert.equal(valid.status, 200);
        await valid.text();
        const invalid = await send(path, true);
        assert.equal(invalid.status, 400);
        await invalid.text();
      })
    );
    await Promise.all(
      ["keys/issue", "keys/rotate"].map(async (path) => {
        const rejected = await send(path, true);
        assert.equal(rejected.status, 401);
        assert.deepEqual(await rejected.json(), { error: "access_denied" });
      })
    );
    assert.equal(seen.length, 4);
  } finally {
    await close(server);
  }
});
