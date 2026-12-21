import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";

import { boundAccessClient } from "access/client";
import type { Principal } from "access/client";
import { respondReady } from "access/testing";
import { test } from "vitest";

import { teamDoor } from "../src/team/transport.ts";
import { listen } from "./relay-fixtures.ts";

const KEY = "k".repeat(43);
const DENIED_KEY = "d".repeat(43);
const token = {
  pool: "synthetic-pool",
  owner: "synthetic-owner-proof-key",
  generation: 1,
};
const principal: Principal = {
  caller: "synthetic-caller",
  credential: "synthetic-credential",
  team: "synthetic-team",
  admin: false,
  expiresAt: Date.now() + 60_000,
  maxConcurrent: 1,
  entitlements: [],
};
const body = JSON.stringify({
  model: "synthetic-model",
  messages: [{ role: "user", content: "hello" }],
});

interface SystemOptions {
  readonly holdFirstChallenge?: boolean;
  readonly unavailableOnVerify?: number;
}

const unexpected = (): never => {
  throw new Error("Unexpected route");
};

const system = async (options: SystemOptions = {}) => {
  let challenges = 0;
  let verifications = 0;
  let dispatches = 0;
  const lateChallenge = Promise.withResolvers<() => void>();
  const accessServer = createServer((req, res) => {
    req.resume();
    if (req.url === "/internal/ready" && req.method === "GET") {
      challenges += 1;
      if (challenges === 1 && options.holdFirstChallenge === true) {
        lateChallenge.resolve(() => {
          respondReady(req, res, token);
        });
        return;
      }
      respondReady(req, res, token);
      return;
    }
    if (req.url === "/internal/verify" && req.method === "POST") {
      verifications += 1;
      const key = req.headers.authorization?.replace(/^Bearer /u, "");
      if (key === DENIED_KEY) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "access_denied" }));
        return;
      }
      if (verifications === options.unavailableOnVerify) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(principal));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unavailable" }));
  });
  const accessPort = await listen(accessServer);
  const access = boundAccessClient(accessPort, token);
  const door = teamDoor({
    authorize: async (key, signal) => {
      await access.verify(key, signal);
      const recheck = async (checkSignal: AbortSignal) => {
        await access.verify(key, checkSignal);
      };
      return {
        discover: unexpected,
        dispatch: async (_request, output): Promise<undefined> => {
          dispatches += 1;
          assert.ok(output.write);
          await output.write(Buffer.from('{"answer":"synthetic"}'), false);
        },
        recheck,
      };
    },
    access: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 60_000,
  });
  const port = await listen(door.server);
  const close = async () => {
    const accessClosed = once(accessServer, "close");
    door.close();
    accessServer.closeAllConnections();
    accessServer.close();
    await accessClosed;
  };
  return {
    close,
    port,
    counts: () => ({ challenges, dispatches, verifications }),
    lateChallenge: lateChallenge.promise,
  };
};

const post = async (
  port: number,
  key?: string,
  authorization: string | undefined = key === undefined
    ? undefined
    : `Bearer ${key}`
) => {
  const headers = new Headers({ "content-type": "application/json" });
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  return await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers,
    body,
  });
};

test("a late Access challenge timeout is unavailable, and the same key works after its late reply", async () => {
  const app = await system({ holdFirstChallenge: true });
  try {
    const unavailable = await post(app.port, KEY);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("retry-after"), "1");
    assert.deepEqual(await unavailable.json(), {
      error: { code: "unavailable", message: "unavailable" },
    });
    assert.deepEqual(app.counts(), {
      challenges: 1,
      dispatches: 0,
      verifications: 0,
    });

    const reply = await app.lateChallenge;
    reply();
    const accepted = await post(app.port, KEY);
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { answer: "synthetic" });
    assert.deepEqual(app.counts(), {
      challenges: 3,
      dispatches: 1,
      verifications: 2,
    });
  } finally {
    await app.close();
  }
});

test("a verified denial and malformed or missing keys are unauthorized without a retry hint", async () => {
  const app = await system();
  try {
    const denied = await post(app.port, DENIED_KEY);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.has("retry-after"), false);
    assert.deepEqual(await denied.json(), {
      error: { code: "unauthorized", message: "unauthorized" },
    });

    const malformed = await post(app.port, undefined, "Bearer malformed");
    assert.equal(malformed.status, 401);
    assert.equal(malformed.headers.has("retry-after"), false);
    assert.deepEqual(await malformed.json(), {
      error: { code: "unauthorized", message: "unauthorized" },
    });

    const missing = await post(app.port);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.has("retry-after"), false);
    assert.deepEqual(await missing.json(), {
      error: { code: "unauthorized", message: "unauthorized" },
    });
    assert.deepEqual(app.counts(), {
      challenges: 1,
      dispatches: 0,
      verifications: 1,
    });
  } finally {
    await app.close();
  }
});

test("an Access outage during the HTTP recheck after its body still returns unavailable", async () => {
  const app = await system({ unavailableOnVerify: 2 });
  try {
    const response = await post(app.port, KEY);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.deepEqual(await response.json(), {
      error: { code: "unavailable", message: "unavailable" },
    });
    assert.deepEqual(app.counts(), {
      challenges: 2,
      dispatches: 0,
      verifications: 2,
    });
  } finally {
    await app.close();
  }
});

test("an unavailable WebSocket verifier returns 503 with Retry-After", async () => {
  const app = await system({ unavailableOnVerify: 1 });
  try {
    const handshake = request({
      host: "127.0.0.1",
      port: app.port,
      path: "/v1/responses",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        "sec-websocket-version": "13",
        authorization: `Bearer ${KEY}`,
      },
    });
    const answer = Promise.withResolvers<IncomingMessage>();
    handshake.once("response", answer.resolve);
    handshake.once("error", answer.reject);
    handshake.once("upgrade", (_, socket) => {
      socket.destroy();
      answer.reject(new Error("Unexpected upgrade"));
    });
    handshake.end();
    const result = await answer.promise;
    result.resume();
    assert.equal(result.statusCode, 503);
    assert.equal(result.headers["retry-after"], "1");
    assert.equal(app.counts().dispatches, 0);
  } finally {
    await app.close();
  }
});
