import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";

import { isString } from "effect/Predicate";
import { test } from "vitest";

import { clean, run, started } from "./daemon-fixture.ts";
import { captureExit } from "./exits.ts";
import { probePort } from "./ports.ts";
import { workerFailure } from "./receipt.ts";
import { registerStop } from "./scratch.ts";

test.each([
  [0, null, true, false, undefined],
  [0, null, false, false, "worker exited before stop with 0/null"],
  [1, null, false, false, "worker exited before stop with 1/null"],
  [0, null, true, true, "worker was force-killed"],
  [null, "SIGKILL", true, true, "worker was force-killed"],
  [1, null, true, false, "worker exited with 1/null"],
  [null, "SIGTERM", true, false, "worker exited with null/SIGTERM"],
] as const)(
  "worker exit %s/%s, sent TERM %s, forced %s",
  (code, signal, sentTerm, forced, expected) => {
    assert.equal(workerFailure({ code, signal, sentTerm, forced }), expected);
  }
);

test("an early stop and disposal share one forced outcome, even with code zero", async () => {
  const { workerExit, recordExit } = captureExit();
  const { scope, daemon, reports, dir } = await started({ worker: workerExit });
  const forced = { ...clean, forced: true };
  let stops = 0;
  const stopped = Promise.resolve(forced);
  const stop = registerStop(
    scope,
    async () => {
      stops += 1;
      return await stopped;
    },
    recordExit
  );
  await stop();
  await stop();
  await assert.rejects(scope.disposeAsync(), {
    message: `worker was force-killed (kept ${dir})`,
  });
  assert.ok(existsSync(dir));
  const receipt = await daemon.receipt();
  assert.equal(stops, 1);
  assert.equal(receipt.verdict, "exited");
  assert.deepEqual(receipt.worker, forced);
  assert.deepEqual(reports, [receipt]);
});

test("a required HTTP port must also be conclusively free", async () => {
  const { scope, daemon, pulseWhile, listen } = run({
    httpRequired: true,
    probe: (_host, port) => (port === 8002 ? "inconclusive" : "free"),
  });
  pulseWhile((ms) => ms <= 100);
  listen("socks");
  listen("http", 11, undefined, 8002);
  await daemon.started();
  await assert.rejects(scope.disposeAsync(), /inconclusive/u);
  const receipt = await daemon.receipt();
  assert.equal(receipt.verdict, "exited");
  assert.equal(receipt.instances[0]?.http, "inconclusive");
});

test("an unexpected HTTP receipt is probed but cannot enable a disabled listener", async () => {
  const { scope, daemon, listen } = await started();
  listen("http", 11, undefined, 8002);
  await assert.rejects(scope.disposeAsync(), /egress port/u);
  const receipt = await daemon.receipt();
  assert.equal(receipt.instances[0]?.http, "disabled");
  assert.equal(receipt.ports.daemon[1]?.kind, "http");
});

const noListener = () => "free" as const;

test("real loopback binds distinguish occupied and free", async () => {
  const host = "127.0.0.1";
  const server = createServer();
  server.listen(0, host);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !isString(address));
  const { port } = address;
  try {
    const { daemon, scope } = await started({
      port,
      probe: async (ip, number) =>
        number === port ? await probePort(ip, number, noListener) : "free",
    });
    await assert.rejects(scope.disposeAsync(), /occupied/u);
    const { ports } = await daemon.receipt();
    assert.deepEqual(ports.worker, {
      port,
      state: "occupied",
    });
  } finally {
    await server[Symbol.asyncDispose]();
  }
  assert.equal(await probePort(host, port, noListener), "free");
  assert.equal(await probePort(host, 65_536, noListener), "inconclusive");
});

test.each([
  [8000, "inconclusive"],
  [8001, "inconclusive"],
  [8001, "occupied"],
] as const)(
  "an exited daemon cannot pass with port %i %s",
  async (bad, state) => {
    const { daemon, scope, dir } = await started({
      probe: (_host, port) => (port === bad ? state : "free"),
    });
    await assert.rejects(scope.disposeAsync(), /occupied or inconclusive/u);
    assert.ok(existsSync(dir));
    const receipt = await daemon.receipt();
    assert.equal(receipt.verdict, "exited");
    assert.equal(
      bad === 8000
        ? receipt.ports.worker.state
        : receipt.ports.daemon[0]?.state,
      state
    );
  }
);

test("IPv6 loopback distinguishes an occupied daemon endpoint from a free one", async ({
  skip,
}) => {
  const host = "::1";
  const server = createServer();
  try {
    server.listen(0, host);
    await once(server, "listening");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "EADDRNOTAVAIL" ||
        error.code === "EAFNOSUPPORT" ||
        error.code === "EPROTONOSUPPORT")
    ) {
      skip(`IPv6 loopback unavailable (${error.code})`);
    }
    throw error;
  }
  const address = server.address();
  assert.ok(address !== null && !isString(address));
  const { port } = address;
  try {
    const { daemon, scope, listen, pulseWhile } = run({
      probe: async (ip, number) =>
        ip === host ? await probePort(ip, number, noListener) : "free",
    });
    listen("socks", 11, undefined, port, host);
    pulseWhile((ms) => ms <= 100);
    await daemon.started();
    await assert.rejects(scope.disposeAsync(), /occupied/u);
    const { ports, instances } = await daemon.receipt();
    assert.equal(instances[0]?.endpoints.socks?.host, host);
    assert.equal(ports.daemon[0]?.host, host);
    assert.equal(ports.daemon[0]?.port, port);
    assert.equal(ports.daemon[0]?.state, "occupied");
  } finally {
    await server[Symbol.asyncDispose]();
  }
  assert.equal(await probePort(host, port, noListener), "free");
});

test.each(["occupied", "inconclusive", "free"] as const)(
  "a successful bind still requires the independent listener check (%s)",
  async (state) => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    await server[Symbol.asyncDispose]();
    assert.ok(address !== null && !isString(address));
    const checks: number[] = [];
    const result = await probePort("127.0.0.1", address.port, (port) => {
      checks.push(port);
      return state;
    });
    assert.deepEqual(checks, [address.port]);
    assert.equal(result, state);
  }
);

test("the worker and every SOCKS and HTTP port are checked across replacements", async () => {
  const checks: number[] = [];
  const rig = run({
    httpRequired: true,
    probe: (_host, port) => {
      checks.push(port);
      return port === 8004 ? "occupied" : "free";
    },
  });
  rig.listen("socks");
  rig.listen("http", 11, undefined, 8002);
  rig.pulse(11);
  rig.pulseWhile((ms) => ms === 50);
  await rig.daemon.started();
  rig.listen("socks", 22, undefined, 8003);
  rig.listen("http", 22, undefined, 8004);
  rig.pulse(22);
  await assert.rejects(rig.scope.disposeAsync(), /occupied/u);
  assert.deepEqual(checks, [8000, 8001, 8002, 8003, 8004]);
  const { instances } = await rig.daemon.receipt();
  assert.equal(instances[1]?.http, "occupied");
  assert.ok(existsSync(rig.dir));
});
