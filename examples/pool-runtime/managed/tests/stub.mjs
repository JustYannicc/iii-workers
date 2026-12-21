import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer } from "node:net";

import { registerWorker } from "iii-sdk";

import {
  verifyPeer,
  connectManaged,
  requirePeerSupport,
} from "../../../../packages/unix-peer/src/index.ts";

const name = process.argv[2];
const env = process.env;

async function service() {
  requirePeerSupport();
  const path = env.POOLS_SOCKET;
  const options = {
    path,
    localUid: process.getuid(),
    expectUid: Number(env.POOLS_PEER_UID),
    expectGid: Number(env.POOLS_PEER_GID),
  };
  assert.equal(process.getuid(), 10002);
  assert.equal(path, "/run/managed/worker.sock");
  assert.deepEqual(readdirSync("/run/managed"), []);
  process.umask(0o117);
  const server = createServer({ pauseOnConnect: true }, async (socket) => {
    socket.on("error", () => socket.destroy());
    const start = performance.now();
    if (!(await verifyPeer(socket, options))) return;
    const elapsed = performance.now() - start;
    let received = "";
    socket.on("data", (body) => {
      received += body.toString();
      if (received.length < 4) return;
      assert.equal(received, "ping");
      socket.end(JSON.stringify({ answer: "pong", serverMs: elapsed }));
    });
    socket.resume();
  });
  server.listen(path);
  await once(server, "listening");
  if (process.argv[3] === "interrupt") {
    console.log("bound before registration");
    process.kill(process.pid, "SIGSTOP");
  }
}

async function gateway() {
  const managed = process.env.GATEWAY_MODE === "managed";
  const path = env.GATEWAY_MANAGED_SOCKET;
  const options = {
    path,
    localUid: Number(env.GATEWAY_MANAGED_LOCAL_UID),
    expectUid: Number(env.GATEWAY_MANAGED_PEER_UID),
    expectGid: Number(env.GATEWAY_MANAGED_PEER_GID),
  };
  if (managed) requirePeerSupport();
  assert.equal(process.getuid(), managed ? 10003 : 10001);
  assert.equal(path, managed ? "/run/managed/worker.sock" : undefined);
  const server = httpServer(async (req, res) => {
    assert.equal(req.url, "/v1");
    if (!managed) {
      res.end("personal");
      return;
    }
    try {
      const start = performance.now();
      const stream = await connectManaged(options);
      const clientMs = performance.now() - start;
      stream.setTimeout(3000, () => stream.destroy(new Error("stub timeout")));
      stream.write("ping");
      let reply = "";
      for await (const chunk of stream) reply += chunk.toString();
      res.end(JSON.stringify({ ...JSON.parse(reply), clientMs }));
    } catch {
      res.writeHead(503).end("unavailable");
    }
  });
  server.listen(39870, "127.0.0.1");
  await once(server, "listening");
}

async function start() {
  if (name === "pools") await service();
  else if (name === "gateway") await gateway();
  else assert.equal(name, "other");
  const port = name === "pools" ? 39871 : 39869;
  assert.equal(process.env.III_URL, `ws://127.0.0.1:${port}`);
  const worker = registerWorker(process.env.III_URL, {
    workerName: name,
    otel: { enabled: false },
    enableMetricsReporting: false,
  });
  worker.registerFunction(`${name}::fixture`, async () => ({ ready: true }));
}

start().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
