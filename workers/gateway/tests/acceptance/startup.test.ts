import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { epoch, nonce, run } from "./daemon-fixture.ts";
import { waitForWorker } from "./scratch.ts";

test.each([19_999, 20_000, 20_001])(
  "a matching worker listener observation takes %i ms",
  async (duration) => {
    let now = 42_000;
    const ready = waitForWorker(
      "test",
      () => {
        now += duration;
        return true;
      },
      () => now
    );
    if (duration < 20_000) {
      await ready;
      return;
    }
    await assert.rejects(ready, /worker not listening within 20 s/u);
  }
);

test.each([4900, 5000, 5100])(
  "startup evidence published at 4900 ms is read at %i ms",
  async (readAt) => {
    const rig = run();
    rig.pulse(11);
    rig.writers.push((ms) => {
      if (ms === 4900) {
        rig.listen("socks");
        rig.pulse(11);
        rig.advance(readAt - ms);
      }
    });
    if (readAt === 4900) {
      await rig.daemon.started();
      assert.equal(rig.ticks.at(-1), 4900);
      await rig.scope.disposeAsync();
    } else {
      await assert.rejects(rig.daemon.started(), {
        message: `Test daemon not ready within 5 s (kept ${rig.dir})`,
      });
      await assert.rejects(
        rig.scope.disposeAsync(),
        /did not complete startup/u
      );
    }
    assert.ok(existsSync(rig.dir));
    const receipt = await rig.daemon.receipt();
    assert.equal(receipt.instances[0]?.heartbeat, epoch + 4900);
    assert.equal(receipt.instances[0]?.endpoints.socks?.at, epoch + 4900);
  }
);

test("replacement before the first heartbeat cannot erase a pidfile observation", async () => {
  const rig = run();
  rig.writers.push((ms) => {
    if (ms === 50) {
      writeFileSync(rig.pidfile, "22");
      rig.listen("socks", 22);
    }
    if (ms <= 100) {
      rig.pulse(22);
    }
  });
  await assert.rejects(rig.daemon.started(), /missing pidfile evidence/u);
  await assert.rejects(rig.scope.disposeAsync(), /missing pidfile evidence/u);
  const { pidfile } = await rig.daemon.receipt();
  assert.deepEqual(pidfile.observed, [11, 22]);
  assert.deepEqual(pidfile.unmatched, [11]);
  assert.equal(pidfile.beforeStop, 22);
  assert.ok(existsSync(rig.dir));
});

test("an earlier pidfile PID can supply its markers after replacement", async () => {
  const rig = run();
  rig.writers.push((ms) => {
    if (ms === 50) {
      writeFileSync(rig.pidfile, "22");
      rig.listen("socks", 22);
    }
    if (ms === 150) {
      rig.listen("socks");
      rig.pulse(11);
    }
    if (ms === 200) {
      rig.pulse(11);
    }
    if (ms <= 200) {
      rig.pulse(22);
    }
  });
  await rig.daemon.started();
  assert.equal(rig.ticks.at(-1), 200);
  await rig.scope.disposeAsync();
  const { pidfile } = await rig.daemon.receipt();
  assert.deepEqual(pidfile.observed, [11, 22]);
  assert.deepEqual(pidfile.unmatched, []);
});

test.each([
  "heartbeat alone",
  "still heartbeat",
  "unpaired intent",
  "unpaired receipt",
  "missing required HTTP",
  "invalid nonce",
  "non-loopback address",
])("startup refuses an earlier instance with %s", async (gap) => {
  const httpRequired = gap === "missing required HTTP";
  const rig = run({ httpRequired });
  const writer = gap === "invalid nonce" ? "bad" : nonce;
  rig.pulse(9, writer);
  if (gap !== "heartbeat alone") {
    const host = gap === "non-loopback address" ? "192.0.2.1" : "127.0.0.1";
    rig.listen("socks", 9, writer, 8009, host);
  }
  if (gap === "unpaired intent") {
    rig.intent("http", 9);
  }
  if (gap === "unpaired receipt") {
    rmSync(path.join(rig.state, `intent.9.${writer}.socks`));
  }
  rig.pulse(11);
  rig.listen("socks");
  if (httpRequired) {
    rig.listen("http");
  }
  rig.writers.push((ms) => {
    if (ms === 50 && gap !== "still heartbeat") {
      rig.pulse(9, writer);
    }
    if (ms === 100) {
      rig.pulse(11);
    }
  });
  await assert.rejects(
    rig.daemon.started(),
    /Invalid daemon listener|advancing heartbeat/u
  );
  await assert.rejects(rig.scope.disposeAsync());
});

test("an earlier complete instance can advance before its replacement", async () => {
  const rig = run();
  rig.pulse(9);
  rig.listen("socks", 9);
  rig.writers.push((ms) => {
    if (ms === 50) {
      rig.pulse(9);
      rig.listen("socks");
      rig.pulse(11);
    }
    if (ms === 100) {
      rig.pulse(11);
    }
  });
  await rig.daemon.started();
  await rig.scope.disposeAsync();
  const { instances } = await rig.daemon.receipt();
  assert.equal(instances.length, 2);
});
