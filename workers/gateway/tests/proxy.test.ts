import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";

import { test } from "vitest";

import { proxyClient, SignInBlockedError } from "../src/proxy/client.ts";

const ticket = {
  account: "slot",
  id: "attempt",
  model: "canonical",
  provider: "codex",
};

test("the private client sends only the admitted route and binds both steps to one admin", async () => {
  const dir = mkdtempSync("/tmp/proxy-");
  const socket = `${dir}/in`;
  const key = randomBytes(32).toString("hex");
  const session = randomBytes(24).toString("hex");
  const requests: string[] = [];
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(403);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      if (req.url === "/inventory") {
        res.end("[{}]");
        return;
      }
      if (req.headers["x-pool-account"] === "blocked") {
        res.writeHead(409);
        res.end();
        return;
      }
      if (req.headers["x-pool-account"] !== ticket.account) {
        res.writeHead(400);
        res.end();
        return;
      }
      requests.push(body);
      if (req.url === "/start") {
        res.end(
          JSON.stringify({
            url: "https://auth.openai.com/oauth/authorize?state=test",
          })
        );
        return;
      }
      if (req.url === "/complete") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (
        req.headers["x-pool-provider"] !== ticket.provider ||
        req.headers["x-pool-model"] !== ticket.model
      ) {
        res.writeHead(400);
        res.end();
        return;
      }
      res.writeHead(429, {
        "retry-after": "7",
        "set-cookie": "private",
        "x-provider": "private",
      });
      res.end();
    });
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const client = proxyClient(socket, key);
    await assert.rejects(client.inventory(), /unavailable/u);
    await assert.rejects(client.signIn("blocked", session), SignInBlockedError);
    await assert.rejects(
      client.complete("blocked", session, "local"),
      SignInBlockedError
    );
    await client.signIn(ticket.account, session);
    await client.complete(ticket.account, session, "local");
    await client.signIn(ticket.account, "different");
    const [first, finish, second] = requests;
    assert.ok(
      first !== undefined && finish !== undefined && second !== undefined
    );
    assert.ok(!first.includes(session));
    assert.equal(first.replace("}", ""), finish.split(",")[0]);
    assert.notEqual(first, second);
    const body = Buffer.from("{}");
    const response = await client.dispatch(ticket, "/v1/responses", body);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "7");
    assert.equal(response.headers.has("x-provider"), false);
    assert.equal(response.headers.has("set-cookie"), false);
    await response.text();
    await assert.rejects(client.dispatch(ticket, "/start", body));
    assert.equal(requests.length, 4);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readiness compares opaque slot identities and flags before accepting grants", async () => {
  const dir = mkdtempSync("/tmp/check-");
  const socket = `${dir}/in`;
  const key = randomBytes(32).toString("hex");
  const a = {
    account: "first",
    provider: "gemini-api",
    service: true,
    inactive: true,
  };
  const b = {
    account: "second",
    provider: "codex",
    service: false,
    inactive: false,
  };
  const slots = [a, b];
  const probe = randomBytes(32).toString("hex");
  const probes: (string | string[] | undefined)[] = [];
  let ready = false;
  const server = createServer((req, res) => {
    if (req.url === "/vault-ready") {
      probes.push(req.headers["x-pool-probe"]);
    }
    if (
      req.headers.authorization !== `Bearer ${key}` ||
      req.method !== "POST"
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.url === "/accounting") {
      res.end("[]");
      return;
    }
    if (req.url === "/vault-ready" && !ready) {
      res.writeHead(503);
      res.end();
      return;
    }
    res.end(JSON.stringify(slots));
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const client = proxyClient(socket, key, [
      { account: b.account, provider: b.provider },
      a,
    ]);
    assert.equal(await client.matchesSlots(), true);
    assert.equal(await client.vaultReady(), false);
    assert.deepEqual(await client.accounting(), []);
    ready = true;
    assert.equal(await client.vaultReady(), true);
    assert.equal(await client.vaultReady(undefined, probe), true);
    assert.equal(await client.vaultReady(), true);
    assert.deepEqual(probes, [undefined, undefined, probe, undefined]);
    assert.equal(await proxyClient(socket, key).vaultReady(), false);
    await Promise.all(
      [
        [a],
        [b, b],
        [{ ...a, inactive: false }, b],
        [a, { ...b, service: true }],
        [a, { ...b, provider: "claude" }],
      ].map(async (invalid) => {
        const mismatched = proxyClient(socket, key, invalid);
        assert.equal(await mismatched.matchesSlots(), false);
        assert.equal(await mismatched.vaultReady(), false);
      })
    );
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unavailable slot preserves its sibling and each read requires the configured membership", async () => {
  const dir = mkdtempSync("/tmp/caps-");
  const socket = `${dir}/in`;
  const key = randomBytes(32).toString("hex");
  const a = { account: "one", provider: "codex" };
  const b = {
    account: "two",
    provider: "gemini-api",
    inactive: true,
    service: true,
  };
  const active = { ...a, status: "connected", method: "loopback" };
  const service = { account: "three", provider: "gemini-api", service: true };
  const sibling = {
    account: service.account,
    provider: service.provider,
    method: "service",
    status: "connected",
  };
  const inactive = {
    account: b.account,
    provider: b.provider,
    status: "inactive",
    method: "unavailable",
  };
  const healthy = [inactive, active, sibling];
  const degraded = [
    { ...active, method: "unavailable", status: "unavailable" },
    sibling,
    inactive,
  ];
  const invalid = [
    [active, sibling],
    [inactive, sibling],
    [active, active, sibling],
    [...healthy, active],
    [inactive, { ...active, provider: "claude" }, sibling],
    [inactive, { ...active, account: "other" }, sibling],
    [
      active,
      { ...inactive, status: "disconnected", method: "service" },
      sibling,
    ],
    [inactive, { ...active, status: "unavailable" }, sibling],
    [inactive, active, { ...sibling, method: "unavailable" }],
  ];
  const waiting = [inactive, { ...active, status: "not_rotated" }, sibling];
  const replies = [degraded, waiting, healthy, ...invalid, healthy];
  let reads = 0;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/capabilities");
    reads += 1;
    res.end(JSON.stringify(replies.shift()));
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const client = proxyClient(socket, key, [a, b, service]);
    assert.deepEqual(await client.capabilities(), degraded);
    assert.deepEqual(await client.capabilities(), waiting);
    assert.deepEqual(await client.capabilities(), healthy);
    await Promise.all(
      invalid.map(async () => {
        await assert.rejects(client.capabilities(), /unavailable/u);
      })
    );
    assert.deepEqual(await client.capabilities(), healthy);
    assert.equal(reads, 4 + invalid.length);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the pending read sends just the slot and an empty object and requires a definitive reply", async () => {
  const dir = mkdtempSync("/tmp/proxy-");
  const socket = `${dir}/in`;
  const client = proxyClient(socket, randomBytes(32).toString("hex"));
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/sign-in/pending");
      assert.equal(Buffer.concat(chunks).toString(), "{}");
      const account = req.headers["x-pool-account"];
      if (account === "forbidden") {
        res.writeHead(403);
      }
      if (account === "unexpected") {
        res.writeHead(201);
      }
      res.end(
        JSON.stringify(
          account === "invalid"
            ? { pending: 1 }
            : { pending: account === "slot" }
        )
      );
    });
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const signal = AbortSignal.timeout(2000);
    assert.equal(await client.pending("slot", signal), true);
    assert.equal(await client.pending("other", signal), false);
    await assert.rejects(client.pending("unexpected", signal));
    await assert.rejects(client.pending("forbidden", signal));
    await assert.rejects(client.pending("invalid", signal));
    await assert.rejects(client.pending("slot", AbortSignal.abort()));
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});
