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
