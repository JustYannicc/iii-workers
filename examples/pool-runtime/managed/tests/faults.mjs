// The container masks /usr/bin. No caller can select a helper in the package.
import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

import {
  connectManaged,
  requirePeerSupport,
  verifyPeer,
} from "../../../../packages/unix-peer/src/index.ts";

const fault = process.argv[2];
const options = {
  localUid: 10002,
  expectUid: 10003,
  expectGid: 10004,
  path: "/tmp/test.sock",
};

async function exercise() {
  let closedByFixture = false;
  if (fault === "other-platform") {
    Object.defineProperty(process, "platform", { value: "darwin" });
  }
  if (fault === "closed") {
    // Close while verification is in flight, before the successful helper can reply.
    requirePeerSupport();
    subscribe("net.client.socket", ({ socket }) => {
      socket.once("connect", () => {
        subscribe("child_process", ({ process: child }) => {
          child.once("spawn", () => {
            socket.destroy();
            closedByFixture = true;
          });
        });
      });
    });
  } else {
    assert.throws(requirePeerSupport, /verification unavailable/u);
  }
  if (["missing", "other-path", "other-platform"].includes(fault)) return;
  const server = createServer({ pauseOnConnect: true });
  server.listen(options.path);
  await once(server, "listening");
  try {
    const accepted = once(server, "connection");
    const client = connectManaged(options);
    const denied = assert.rejects(client, /Managed service unavailable/u);
    const [stream] = await accepted;
    stream.on("error", () => stream.destroy());
    const verified = verifyPeer(stream, options);
    if (fault === "closed") stream.destroy();
    const [result] = await Promise.all([verified, denied]);
    assert.equal(result, false);
    assert.equal(stream.destroyed, true);
    assert.equal(stream.bytesWritten, 0);
    if (fault === "closed") assert.equal(closedByFixture, true);
    const calls = readFileSync("/tmp/calls", "utf8").trim().split("\n").sort();
    assert.deepEqual(calls, ["client", "server", "startup"]);
  } finally {
    server.close();
  }
}

await exercise();
console.log(fault, "refused");
