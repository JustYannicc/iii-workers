// A test transport for the existing HTTP fixture. Only the verified stream
// carries a request to Pools. No retry, new HTTP agent or pathname reconnect.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import type { Socket } from "node:net";

import {
  connectManaged,
  requirePeerSupport,
} from "../../../../../../packages/unix-peer/src/index.ts";

const fixtureUid = 10_001;
const peer = {
  path: "/mnt/managed/worker.sock",
  localUid: 10_003,
  expectUid: 10_002,
  expectGid: 10_004,
};

const forward = async (request: Socket) => {
  request.on("error", () => {
    request.destroy();
  });
  const stream = await connectManaged(peer);
  if (request.destroyed) {
    stream.destroy();
    return;
  }
  stream.on("error", () => {
    request.destroy();
  });
  stream.on("close", () => {
    request.destroy();
  });
  request.on("close", () => {
    stream.destroy();
  });
  request.pipe(stream).pipe(request);
};

requirePeerSupport();
if (process.argv[2] === "refuse") {
  const started = performance.now();
  await assert.rejects(connectManaged(peer), {
    message: "Managed service unavailable",
  });
  assert.ok(performance.now() - started < 1750);
  process.stdout.write("checked client\n");
} else {
  const relay = "/mnt/relay/client.sock";
  createServer({ pauseOnConnect: true }, (request) => {
    forward(request).catch(() => {
      request.destroy();
    });
  }).listen(relay, () => {
    execFileSync("setfacl", ["-m", `u:${fixtureUid}:rw`, relay]);
  });
}
