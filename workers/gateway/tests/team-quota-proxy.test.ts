import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import {
  proxyClient,
  ProxyReplyTooLargeError,
  SnapshotUnavailableError,
} from "../src/proxy/client.ts";
import { proxyInventoryBytes } from "../src/team/operator-inventory.ts";

test("only limited proxy reads stop at the byte ceiling, including before EOF", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "quota-"));
  const socket = path.join(dir, "proxy");
  const canceled = Promise.withResolvers<undefined>();
  let bytes = proxyInventoryBytes - 1;
  const snapshot = { inventory: [], capabilities: [] };
  const signal = AbortSignal.timeout(21_000);
  let hold = false;
  const proxy = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    if (hold) {
      res.once("close", () => {
        canceled.resolve(undefined);
      });
      res.write("private-marker".padEnd(bytes));
      return;
    }
    res.end(
      (req.url === "/snapshot" ? JSON.stringify(snapshot) : "[]").padEnd(bytes)
    );
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    assert.deepEqual(
      await client.snapshot(signal, proxyInventoryBytes),
      snapshot
    );
    bytes += 2;
    await assert.rejects(
      client.snapshot(signal, proxyInventoryBytes),
      ProxyReplyTooLargeError
    );
    assert.deepEqual(await client.inventory(), []);
    hold = true;
    await assert.rejects(
      client.snapshot(signal, proxyInventoryBytes),
      (error) =>
        error instanceof ProxyReplyTooLargeError &&
        !String(error).includes("private-marker")
    );
    await canceled.promise;
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a snapshot is one authenticated empty POST and never probes a missing round", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "snapshot-"));
  const socket = path.join(dir, "proxy");
  const key = randomBytes(32).toString("hex");
  const slot = { provider: "codex", account: "one" };
  let code = 503;
  let observedAt: number | undefined;
  let calls = 0;
  const proxy = createServer((req, res) => {
    calls += 1;
    assert.equal(req.url, "/snapshot");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, `Bearer ${key}`);
    assert.equal(req.headers["content-length"], "0");
    req.resume();
    res.writeHead(code, { "content-type": "application/json" });
    res.end(
      code === 503
        ? ""
        : JSON.stringify({
            inventory: [],
            capabilities: [
              { ...slot, observedAt, status: "connected", method: "loopback" },
            ],
          })
    );
  });
  try {
    proxy.listen(socket);
    await once(proxy, "listening");
    const client = proxyClient(socket, key, [slot]);
    const read = async () =>
      await client.snapshot(AbortSignal.timeout(21_000), proxyInventoryBytes);
    await assert.rejects(read(), SnapshotUnavailableError);
    code = 200;
    await assert.rejects(read());
    observedAt = 0;
    await assert.rejects(read());
    observedAt = 43_121;
    const reply = await read();
    assert.equal(reply.capabilities[0]?.observedAt, observedAt);
    assert.equal(calls, 4);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
