import assert from "node:assert/strict";
import { createServer, request } from "node:http";

import { onTestFinished, test } from "vitest";

import { takeIn } from "../src/take-in.ts";
import { listenOn } from "./door-fixture.ts";

// Sends these parts and says what the server found, and after how long.
const send = async (
  parts: readonly string[],
  limits: { bytes?: number; ms?: number },
  end = true,
  headers = {}
) => {
  const found = Promise.withResolvers<{ all: boolean; ms: number }>();
  const asked = Promise.withResolvers<undefined>();
  const server = createServer((req, res) => {
    asked.resolve(undefined);
    const from = performance.now();
    const look = async () => {
      const all = await takeIn(req, limits);
      found.resolve({ all, ms: performance.now() - from });
      res.end();
    };
    void look();
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const port = await listenOn(server);
  const sent = request({ port, host: "127.0.0.1", method: "POST", headers });
  sent.on("error", () => {
    // Expected where the server closes first.
  });
  sent.flushHeaders();
  for (const part of parts) {
    sent.write(part);
  }
  if (end) {
    sent.end();
  }
  // Whoever leaves does so once the server knows of them.
  await asked.promise;
  return { found: found.promise, sent };
};

test("the whole content is let in", async () => {
  const { found } = await send(["x".repeat(50_000), "y"], { bytes: 50_001 });
  assert.partialDeepStrictEqual(await found, { all: true });
});

test("one byte too much ends the wait", async () => {
  const { found } = await send(["x".repeat(50_001)], { bytes: 50_000 }, false);
  assert.partialDeepStrictEqual(await found, { all: false });
});

test("a length that is too large by its own word is not waited for", async () => {
  const { found } = await send([], { bytes: 10 }, false, {
    "content-length": "11",
  });
  assert.partialDeepStrictEqual(await found, { all: false });
});

test("whoever sends slowly keeps the connection only so long", async () => {
  const { found } = await send(["x"], { ms: 100 }, false);
  const { all, ms } = await found;
  assert.equal(all, false);
  assert.ok(ms >= 95);
});

test("a caller who leaves ends the wait", async () => {
  const { found, sent } = await send(["x"], { ms: 20_000 }, false);
  sent.destroy();
  const { all, ms } = await found;
  assert.equal(all, false);
  assert.ok(ms < 10_000);
});
