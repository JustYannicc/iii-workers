import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { clean, epoch, nonce, run, started } from "./daemon-fixture.ts";
import type { Probe } from "./ports.ts";
import { lsofPath } from "./startup-lsof.ts";

const other = "b".repeat(32);

test.each(["http", "socks"] as const)(
  "startup waits for both listeners when %s opens first",
  async (first) => {
    const probes: string[] = [];
    const probe: Probe = (host, port) => {
      probes.push(`${host}:${port}`);
      return "free";
    };
    const { daemon, scope, writers, pulse, pulseWhile, listen, reports } = run({
      httpRequired: true,
      probe,
    });
    pulse(11);
    pulseWhile((ms) => ms <= 100);
    const open = (kind: "socks" | "http") => {
      if (kind === "http") {
        listen(kind, 11, nonce, 8002, "::1");
      } else {
        listen(kind);
      }
    };
    open(first);
    writers.push((ms) => {
      if (ms === 100) {
        open(first === "socks" ? "http" : "socks");
      }
    });
    await daemon.started();
    writers.length = 0;
    await scope.disposeAsync();
    const receipt = await daemon.receipt();
    assert.deepEqual(reports, [receipt]);
    assert.deepEqual(receipt, {
      verdict: "exited",
      lsofPath,
      unreadable: false,
      vanished: [],
      worker: clean,
      pidfile: {
        observed: [11],
        unmatched: [],
        running: [11],
        beforeStop: 11,
        leftAfterShutdown: false,
      },
      instances: [
        {
          pid: 11,
          nonce,
          heartbeat: epoch + 100,
          revoked: false,
          fault: false,
          intended: { socks: true, http: true },
          endpoints: {
            socks: {
              host: "127.0.0.1",
              port: 8001,
              at: epoch + (first === "socks" ? 0 : 100),
            },
            http: {
              host: "::1",
              port: 8002,
              at: epoch + (first === "http" ? 0 : 100),
            },
          },
          listened: { socks: true, http: true },
          socks: "free",
          http: "free",
        },
      ],
      ports: {
        worker: { port: 8000, state: "free" },
        daemon: [
          {
            pid: 11,
            nonce,
            kind: "socks",
            host: "127.0.0.1",
            port: 8001,
            state: "free",
          },
          {
            pid: 11,
            nonce,
            kind: "http",
            host: "::1",
            port: 8002,
            state: "free",
          },
        ],
      },
    });
    assert.deepEqual(probes, ["127.0.0.1:8000", "127.0.0.1:8001", "::1:8002"]);
  }
);

test("losing both listener files fails even though the cached pair still matches", async () => {
  const { daemon, scope, state, dir } = await started();
  const files = [`intent.11.${nonce}.socks`, `listening.11.${nonce}.socks`];
  for (const file of files) {
    rmSync(path.join(state, file));
  }
  await assert.rejects(scope.disposeAsync(), /markers vanished/u);
  const {
    instances: [entry],
    vanished,
  } = await daemon.receipt();
  assert.deepEqual(vanished, files);
  assert.ok(existsSync(dir));
  assert.equal(entry?.http, "disabled");
  assert.equal(entry.socks, "free");
});

test("an advancing heartbeat with missing required HTTP cannot pass", async () => {
  const { daemon, scope, pulseWhile, listen } = run({ httpRequired: true });
  pulseWhile((ms) => ms < 1000);
  listen("socks");
  await assert.rejects(daemon.started(), /required listener/u);
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
  const receipt = await daemon.receipt();
  assert.equal(receipt.verdict, "exited");
  assert.equal(receipt.instances[0]?.http, "missing");
});

test("a cancelled start with no evidence fails even with quiet settlement", async () => {
  const { daemon, scope } = run();
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
  const receipt = await daemon.receipt();
  assert.deepEqual(receipt.instances, []);
  assert.equal(receipt.verdict, "exited");
});

test("a still heartbeat and a different writer's advances cannot prove startup", async () => {
  const { daemon, scope, pulse, listen, writers } = run();
  pulse(11);
  listen("socks");
  writers.push((ms) => {
    if (ms > 100 && ms < 500) {
      pulse(11, other);
    }
  });
  await assert.rejects(daemon.started(), /advancing heartbeat/u);
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
  const { instances } = await daemon.receipt();
  assert.deepEqual(
    instances.map((entry) => entry.socks),
    ["free", "missing"]
  );
});

test("PID and port reuse keep both origins and independent marker history", async () => {
  const { daemon, scope, listen, pulse, markAt } = await started();
  markAt(0, "revoked.11");
  pulse(11, other);
  listen("socks", 11, other);
  markAt(250, "fault.11", other);
  await assert.rejects(scope.disposeAsync(), /watchdog fault/u);
  const receipt = await daemon.receipt();
  assert.deepEqual(
    receipt.instances.map(({ nonce: id, revoked, fault }) => [
      id,
      revoked,
      fault,
    ]),
    [
      [nonce, true, false],
      [other, false, true],
    ]
  );
  assert.deepEqual(
    receipt.ports.daemon.map(({ pid, nonce: id, port }) => [pid, id, port]),
    [
      [11, nonce, 8001],
      [11, other, 8001],
    ]
  );
});

test("the final snapshot captures a replacement first seen during the worker bind probe", async () => {
  const probe: Probe = (_host, port) => {
    if (port === 8000) {
      assert.equal(existsSync(rig.token), false);
      rig.listen("socks", 22, other);
      rig.pulse(22, other);
    }
    return "free";
  };
  const rig = await started({ probe });
  await assert.rejects(rig.scope.disposeAsync(), /outlived the worker/u);
  const receipt = await rig.daemon.receipt();
  assert.equal(receipt.instances[1]?.heartbeat, epoch + 1000);
  assert.deepEqual(receipt.ports.daemon[1], {
    pid: 22,
    nonce: other,
    kind: "socks",
    host: "127.0.0.1",
    port: 8001,
    state: "free",
  });
  assert.ok(existsSync(rig.dir));
});

test("a replacement with complete listener evidence but no heartbeat fails", async () => {
  const { daemon, dir, scope, listen } = await started();
  listen("socks", 33);
  await assert.rejects(scope.disposeAsync(), {
    message: `missing heartbeat evidence (kept ${dir})`,
  });
  const { instances } = await daemon.receipt();
  assert.equal(instances.length, 2);
  assert.equal(instances[1]?.heartbeat, null);
  assert.equal(instances[1]?.socks, "free");
  assert.ok(existsSync(dir));
});

test("a heartbeat-only replacement fails with missing SOCKS despite quiet settlement", async () => {
  const { daemon, scope, pulse } = await started();
  pulse(22);
  await assert.rejects(scope.disposeAsync(), /Missing/u);
  const receipt = await daemon.receipt();
  assert.equal(receipt.verdict, "exited");
  assert.equal(receipt.instances[1]?.socks, "missing");
});

const valid = {
  pid: 22,
  nonce,
  kind: "socks",
  host: "127.0.0.1",
  port: 8002,
  at: epoch,
};
test.each([
  ["malformed", "{"],
  ["partial", JSON.stringify({ pid: 22, nonce })],
  ["pid", JSON.stringify({ ...valid, pid: 33 })],
  ["nonce", JSON.stringify({ ...valid, nonce: other })],
  ["kind", JSON.stringify({ ...valid, kind: "http" })],
  ["unknown kind", JSON.stringify({ ...valid, kind: "udp" })],
  ["host", JSON.stringify({ ...valid, host: "192.0.2.1" })],
  ["wildcard", JSON.stringify({ ...valid, host: "::" })],
  ["other loopback", JSON.stringify({ ...valid, host: "127.0.0.2" })],
  ["fraction", JSON.stringify({ ...valid, port: 8001.5 })],
  ["string port", JSON.stringify({ ...valid, port: "8002" })],
  ["zero port", JSON.stringify({ ...valid, port: 0 })],
  ["large port", JSON.stringify({ ...valid, port: 65_536 })],
  ["timestamp", JSON.stringify({ ...valid, at: null })],
  ["extra data", JSON.stringify({ ...valid, extra: "private marker" })],
] as const)(
  "rejects an invalid listener record (%s) without echoing the content",
  async (why, raw) => {
    const { daemon, scope, state, dir } = await started();
    const kind = why === "unknown kind" ? "udp" : "socks";
    writeFileSync(path.join(state, `listening.22.${nonce}.${kind}`), raw);
    await assert.rejects(
      scope.disposeAsync(),
      /Invalid daemon listener receipt/u
    );
    const receipt = await daemon.receipt();
    assert.equal(receipt.ports.daemon.length, 1);
    assert.ok(!JSON.stringify(receipt).includes("private marker"));
    assert.ok(existsSync(dir));
  }
);

test("a rejected startup receipt remains a failure after removal", async () => {
  const { daemon, scope, state } = run();
  const file = path.join(state, "listening.bad");
  writeFileSync(file, "{}");
  await assert.rejects(daemon.started(), /Invalid daemon listener/u);
  rmSync(file);
  await assert.rejects(scope.disposeAsync(), /Invalid daemon listener/u);
});
