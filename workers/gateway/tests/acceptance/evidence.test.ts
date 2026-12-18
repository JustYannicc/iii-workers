import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { epoch, nonce, run, started } from "./daemon-fixture.ts";
import type { Probe } from "./ports.ts";
import { watchdog } from "./watchdog.ts";

const other = "b".repeat(32);
const badPids = [
  undefined,
  "",
  "1",
  "0",
  "-11",
  "+11",
  "011",
  "11.0",
  "11junk",
  " 11",
  "11\n",
  "2147483648",
  "22",
];
const changePid = (file: string, raw: string | undefined) => {
  if (raw === undefined) {
    rmSync(file);
  } else {
    writeFileSync(file, raw);
  }
};

test.each(badPids)(
  "startup refuses missing or unmatched pidfile %j",
  async (raw) => {
    const { daemon, pidfile, listen, pulse, pulseWhile, scope } = run();
    pulse(11);
    pulseWhile((_ms, running) => running);
    listen("socks");
    changePid(pidfile, raw);
    await assert.rejects(daemon.started(), /missing pidfile evidence/u);
    await assert.rejects(scope.disposeAsync(), /missing pidfile evidence/u);
  }
);

test.each(badPids)(
  "the snapshot before stop refuses missing or unmatched pidfile %j",
  async (raw) => {
    const rig = await started();
    changePid(rig.pidfile, raw);
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `missing pidfile evidence (kept ${rig.dir})`,
    });
    const { pidfile } = await rig.daemon.receipt();
    assert.deepEqual(pidfile.running, [11]);
    assert.equal(pidfile.beforeStop, null);
    assert.ok(existsSync(rig.dir));
  }
);

test("orderly reap removes the pidfile and preserves both running observations", async () => {
  const { daemon, dir, listen, pidfile, pulse, scope } = await started();
  pulse(22);
  listen("socks", 22);
  writeFileSync(pidfile, "22");
  await scope.disposeAsync();
  const receipt = await daemon.receipt();
  assert.deepEqual(receipt.pidfile, {
    observed: [11, 22],
    unmatched: [],
    running: [11, 22],
    beforeStop: 22,
    leftAfterShutdown: false,
  });
  assert.equal(existsSync(pidfile), false);
  assert.ok(existsSync(dir));
});

test.each(["11", "garbage", ""])(
  "a leftover pidfile %j fails a clean exit",
  async (raw) => {
    const rig = await started({ leavePidfile: true });
    rig.writers.push(() => {
      writeFileSync(rig.pidfile, raw);
    });
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `pidfile left after shutdown (kept ${rig.dir})`,
    });
    assert.ok(existsSync(rig.pidfile));
    const { pidfile } = await rig.daemon.receipt();
    assert.equal(pidfile.leftAfterShutdown, true);
  }
);

test("a pidfile first seen after shutdown cannot supply running evidence", async () => {
  const rig = run();
  rig.pulse(11);
  rig.listen("socks");
  rmSync(rig.pidfile);
  rig.writers.push(() => {
    writeFileSync(rig.pidfile, "11");
  });
  await assert.rejects(
    rig.scope.disposeAsync(),
    /missing pidfile evidence.*pidfile left after shutdown/u
  );
  const { pidfile } = await rig.daemon.receipt();
  assert.deepEqual(pidfile.running, []);
  assert.ok(existsSync(rig.dir));
});

test.each([2, 2_147_483_647])("accepts pidfile boundary %i", async (pid) => {
  const { daemon, pidfile, listen, pulse, writers, scope } = run();
  writeFileSync(pidfile, String(pid));
  listen("socks", pid);
  pulse(pid);
  writers.push((ms) => {
    if (ms === 50) {
      pulse(pid);
    }
  });
  await daemon.started();
  await scope.disposeAsync();
});

test.each([1, 2_147_483_648])(
  "rejects out-of-range PID %i even if the markers agree",
  async (pid) => {
    const { pidfile, listen, pulse, scope } = await started();
    writeFileSync(pidfile, String(pid));
    pulse(pid);
    listen("socks", pid);
    await assert.rejects(scope.disposeAsync(), /missing pidfile evidence/u);
  }
);

test("the pidfile cannot combine two instances with a reused PID", async () => {
  const { pidfile, pulse, listen, scope } = await started();
  writeFileSync(pidfile, "22");
  pulse(22);
  listen("socks", 22, other);
  await assert.rejects(
    scope.disposeAsync(),
    /missing heartbeat evidence.*missing pidfile evidence/u
  );
});

test("PID reuse before inspection preserves both writers' heartbeats and markers", async () => {
  const { daemon, markAt, pulse, listen, scope } = await started();
  for (const writer of [nonce, other]) {
    pulse(22, writer);
    listen("socks", 22, writer);
    markAt(0, "revoked.22", writer);
    markAt(0, "fault.22", writer);
  }
  await assert.rejects(scope.disposeAsync(), /watchdog fault/u);
  const { instances } = await daemon.receipt();
  assert.equal(instances.length, 3);
  for (const entry of instances.filter((value) => value.pid === 22)) {
    assert.equal(entry.heartbeat, epoch);
    assert.equal(entry.revoked, true);
    assert.equal(entry.fault, true);
  }
});

test.each(["fault", "revoked", "alive", "intent"])(
  "rejects a mismatched %s nonce",
  async (name) => {
    const { state, scope } = await started();
    const suffix = name === "intent" ? ".socks" : "";
    writeFileSync(
      path.join(state, `${name}.11.${nonce}${suffix}`),
      name === "alive" ? `${other}:${epoch}` : other
    );
    await assert.rejects(
      scope.disposeAsync(),
      name === "intent" ? /Invalid daemon listener/u : /unreadable heartbeats/u
    );
  }
);

test.each(["intent", "listening"])(
  "a vanished %s during the last probe is named at final inspection",
  async (missing) => {
    const file = `${missing}.11.${nonce}.socks`;
    const probe: Probe = (_host, port) => {
      if (port === 8001) {
        rmSync(path.join(rig.state, file));
      }
      return "free";
    };
    const rig = await started({ probe });
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `The test daemon lost marker evidence. incomplete listener evidence. Daemon markers vanished: ${file} (kept ${rig.dir})`,
    });
    const receipt = await rig.daemon.receipt();
    assert.deepEqual(receipt.vanished, [file]);
    assert.ok(existsSync(rig.dir));
  }
);

test("an intent published during the last probe cannot be discarded", async () => {
  const probe: Probe = (_host, port) => {
    if (port === 8001) {
      rig.intent("http");
    }
    return "free";
  };
  const rig = await started({ probe });
  await assert.rejects(rig.scope.disposeAsync(), {
    message: `incomplete listener evidence (kept ${rig.dir})`,
  });
  assert.ok(existsSync(rig.dir));
});

test("a new receipt without an intent cannot pass even with a heartbeat and a free port", async () => {
  const { dir, listen, pulse, scope, state } = await started();
  pulse(22);
  listen("socks", 22);
  rmSync(path.join(state, `intent.22.${nonce}.socks`));
  await assert.rejects(scope.disposeAsync(), {
    message: `incomplete listener evidence (kept ${dir})`,
  });
  assert.ok(existsSync(dir));
});

test("an endpoint first reported during a daemon probe cannot inherit its result", async () => {
  const probe: Probe = (_host, port) => {
    if (port === 8001) {
      rig.pulse(22);
      rig.listen("socks", 22);
    }
    return "free";
  };
  const rig = await started({ probe });
  await assert.rejects(rig.scope.disposeAsync(), /inconclusive/u);
  const receipt = await rig.daemon.receipt();
  assert.equal(receipt.instances[1]?.socks, "inconclusive");
  assert.ok(existsSync(rig.dir));
});

test("the injected watchdog checks the lease before publishing each heartbeat", () => {
  const source = watchdog("/run.token");
  assert.ok(source.includes('token = "/run.token"'));
  assert.ok(
    source.includes(
      String.raw`re.fullmatch(rb'\{"until":([1-9][0-9]{12})\}', f.read())`
    )
  );
  assert.ok(source.includes("time.time_ns() // 1000000 < int(match[1])"));
  assert.ok(source.includes("def heartbeat():\n    check_lease()"));
  assert.ok(source.includes("check_lease()\n    os.replace(pending, pulse)"));
  assert.ok(source.includes("time.sleep(0.05)\n            heartbeat()"));
  assert.ok(
    source.includes(
      "\n    heartbeat()\n    threading.Thread(target=watch_token"
    )
  );
});

test("a lone intent identifies a replacement without heartbeat evidence", async () => {
  const { daemon, dir, scope, intent } = await started();
  intent("socks", 22);
  await assert.rejects(
    scope.disposeAsync(),
    /incomplete listener evidence.*missing heartbeat evidence/u
  );
  const { instances } = await daemon.receipt();
  assert.equal(instances[1]?.pid, 22);
  assert.equal(instances[1]?.heartbeat, null);
  assert.equal(instances[1]?.intended.socks, true);
  assert.ok(existsSync(dir));
});

test("a lone fault identifies an instance even without a heartbeat", async () => {
  const { daemon, markAt, scope } = await started();
  markAt(0, "fault.22");
  await assert.rejects(
    scope.disposeAsync(),
    /watchdog fault.*missing heartbeat evidence/u
  );
  const { instances } = await daemon.receipt();
  assert.equal(instances[1]?.pid, 22);
  assert.equal(instances[1]?.fault, true);
});
