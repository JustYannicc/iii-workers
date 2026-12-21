// A test transport for the existing HTTP fixture. Only the verified stream
// carries a request to Pools. No retry, new HTTP agent or pathname reconnect.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { text } from "node:stream/consumers";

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

// Only a rejection from connectManaged itself counts. An accepted stream
// sends the same request even in a negative case, so the listener sees it.
const checkClient = async (refuse: boolean) => {
  const started = performance.now();
  let stream: Socket | undefined;
  try {
    stream = await connectManaged(peer);
  } catch (error) {
    assert.ok(refuse && error instanceof Error);
    assert.equal(error.message, "Managed service unavailable");
    assert.ok(performance.now() - started < 1750);
  }
  if (stream) {
    stream.write(
      "GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    );
    const response = await text(stream);
    assert.equal(response, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    assert.ok(!refuse);
  } else {
    assert.ok(refuse);
  }
  process.stdout.write("checked client\n");
};

requirePeerSupport();
if (process.argv[2] === undefined) {
  const relay = "/mnt/relay/client.sock";
  createServer({ pauseOnConnect: true }, (request) => {
    forward(request).catch(() => {
      request.destroy();
    });
  }).listen(relay, () => {
    execFileSync("setfacl", ["-m", `u:${fixtureUid}:rw`, relay]);
  });
} else {
  assert.ok(process.argv[2] === "refuse" || process.argv[2] === "control");
  await checkClient(process.argv[2] === "refuse");
}
