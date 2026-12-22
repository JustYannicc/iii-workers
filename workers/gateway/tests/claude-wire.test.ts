import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Redacted } from "effect";
import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { route, sonnet } from "./claude-routes.ts";

test("only a bounded preflight fingerprint reaches the private socket", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(home, "proxy");
  const calls: string[][] = [];
  const proxy = createServer((req, res) => {
    req.resume();
    calls.push(
      req.rawHeaders.flatMap((h, i) =>
        i % 2 === 0 && h.startsWith("x-pool-")
          ? [h, req.rawHeaders[i + 1] ?? ""]
          : []
      )
    );
    res.writeHead(503, { "x-pool-claude-fallback": "private-marker" });
    res.end();
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    const ticket = {
      id: "test",
      provider: "claude",
      account: "a",
      model: "claude-sonnet-4-6",
    };
    const plain = [
      "x-pool-account",
      "a",
      "x-pool-model",
      ticket.model,
      "x-pool-provider",
      "claude",
    ];
    const proof = randomBytes(32).toString("hex");
    const send = async (value?: string) =>
      await client.dispatch(
        ticket,
        "/v1/messages",
        Buffer.from("{}"),
        undefined,
        value === undefined ? undefined : Redacted.make(value),
        () => true
      );
    await assert.rejects(
      client.dispatch(
        ticket,
        "/v1/messages",
        Buffer.from("{}"),
        undefined,
        Redacted.make(proof)
      )
    );
    await send();
    const reply = await send(proof);
    assert.equal(reply.headers.has("x-pool-claude-fallback"), false);
    assert.deepEqual(calls, [
      plain,
      [...plain, "x-pool-claude-fallback", proof],
    ]);
    await Promise.all(
      ["", proof.slice(1), `${proof}0`, `${proof}\n`, proof.repeat(128)].map(
        async (bad) => {
          await assert.rejects(
            send(bad),
            (error) => !String(error).includes(proof)
          );
        }
      )
    );
    assert.equal(calls.length, 2);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("inventory and snapshots require an explicit null on complete Claude counters", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(home, "proxy");
  const slot = route(sonnet, "one", []);
  const windows = slot.windows.map((w) => ({ ...w, resetAt: null }));
  const valid = { ...slot, windows };
  const invalid = [
    { ...valid, provider: "codex" },
    { ...valid, windows: windows.slice(1) },
    ...[undefined, "", false].map((resetAt) => ({
      ...valid,
      windows: windows.map((w) => ({ ...w, resetAt })),
    })),
  ];
  const inventory = [valid, ...invalid];
  const snapshots = [...inventory];
  const proxy = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/snapshot"
          ? { inventory: [snapshots.shift()], capabilities: [] }
          : [inventory.shift()]
      )
    );
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    assert.deepEqual(await client.inventory(), [valid]);
    const read = async () =>
      await client.snapshot(AbortSignal.timeout(5000), 65_536);
    const snapshot = await read();
    assert.deepEqual(snapshot.inventory, [valid]);
    await Promise.all(
      invalid.flatMap(() => [
        assert.rejects(client.inventory()),
        assert.rejects(read()),
      ])
    );
    assert.equal(inventory.length + snapshots.length, 0);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
});
