import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import paths from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import { publish } from "../src/ntfy.ts";

test("the publisher distinguishes refusal before submission from a lost reply", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp("/tmp/notice-");
  const path = paths.join(directory, "send");
  const notice = { title: "Storage", message: "Space is low", priority: 2 };
  const before = await Effect.runPromise(publish(path, notice));
  assert.equal(before.kind, "refused");
  const lines: string[] = [];
  const server = createServer((socket) => {
    socket.setEncoding("utf-8");
    let line = "";
    socket.on("data", (chunk: string) => {
      line += chunk;
      if (!line.endsWith("\n")) {
        return;
      }
      lines.push(line);
      if (lines.length === 1) {
        socket.end();
      } else if (lines.length === 2) {
        socket.end('{"kind":"refused"}\n');
      } else if (lines.length === 3) {
        socket.end('{"kind":"accepted","receipt":"bad"}\n');
      } else {
        socket.end('{"kind":"accepted","receipt":"abcdefghijkl"}\n');
      }
    });
  });
  onTestFinished(async () => {
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(path);
  await once(server, "listening");
  const lost = await Effect.runPromise(publish(path, notice));
  assert.equal(lost.kind, "unknown");
  const refused = await Effect.runPromise(publish(path, notice));
  assert.equal(refused.kind, "refused");
  const malformed = await Effect.runPromise(publish(path, notice));
  assert.equal(malformed.kind, "unknown");
  const remove = { withdraw: "abcdefghijkl" };
  const ack = await Effect.runPromise(publish(path, remove));
  assert.equal(ack.kind, "accepted");
  assert.deepEqual(
    lines,
    [notice, notice, notice, remove].map(
      (value) => `${JSON.stringify(value)}\n`
    )
  );
});
