import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { test } from "vitest";

import {
  epoch,
  failDuringCleanup,
  failDuringLaunch,
  failureMessages,
  nonce,
  run,
  started,
} from "./daemon-fixture.ts";

const verdict = async (daemon: ReturnType<typeof run>["daemon"]) => {
  const result = await daemon.receipt();
  return result.verdict;
};

test("the runner renews its five-second lease every second until revocation", async () => {
  const { advance, pulse, scope, timer, token, writers } = run();
  const read = () => readFileSync(token, "utf-8");
  assert.equal(read(), '{"until":1800000005000}');
  assert.equal(timer.period, 1000);
  advance(1000);
  assert.equal(read(), '{"until":1800000006000}');
  pulse(11);
  let stoppedWithToken = false;
  timer.onStop = () => {
    stoppedWithToken = existsSync(token);
  };
  writers.push((_ms, running) => {
    if (!running) {
      assert.equal(timer.renew, undefined);
    }
  });
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
  assert.equal(stoppedWithToken, true);
  assert.equal(timer.renew, undefined);
  assert.equal(existsSync(token), false);
});

test("a failed renewal leaves the prior lease intact and fails disposal", async () => {
  const { advance, dir, scope, token } = await started();
  mkdirSync(`${token}.next`);
  advance(1000);
  assert.equal(readFileSync(token, "utf-8"), '{"until":1800000005000}');
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon lost its lease during renewal (kept ${dir})`,
  });
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(dir), true);
});

test("startup requires the run token even with a heartbeat", async () => {
  const { daemon, dir, pulse, scope, token, listen } = run();
  listen("socks");
  assert.equal(existsSync(token), true);
  pulse(11);
  rmSync(token);
  await assert.rejects(daemon.started(), /no run token/u);
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
  assert.ok(existsSync(dir));
});

test("startup requires a readable heartbeat", async () => {
  const { daemon, scope } = run();
  await assert.rejects(daemon.started(), /advancing heartbeat/u);
  await assert.rejects(scope.disposeAsync(), /did not complete startup/u);
});

test("an instance stops with the worker once its last heartbeat stays still", async () => {
  const { daemon, dir, scope, ticks } = await started();
  assert.equal(await verdict(daemon), "exited");
  assert.equal(ticks.at(-1), 500);
  await scope.disposeAsync();
  assert.ok(existsSync(dir));
});

test("a last advance restarts the quiet period before token removal", async () => {
  const { daemon, pulseWhile, scope, ticks } = await started();
  pulseWhile((ms) => ms === 450);
  assert.equal(await verdict(daemon), "exited");
  assert.equal(ticks.at(-1), 950);
  await scope.disposeAsync();
});

test("an instance that stops on token removal still outlived the worker", async () => {
  const { daemon, dir, pulseWhile, scope, ticks } = await started();
  pulseWhile((_ms, running) => running);
  assert.equal(await verdict(daemon), "outlived the worker");
  assert.equal(ticks.at(-1), 5000);
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon outlived the worker (kept ${dir})`,
  });
  assert.ok(existsSync(dir));
  assert.equal(await verdict(daemon), "outlived the worker");
});

test("a daemon ignoring token removal keeps evidence and the error names it", async () => {
  const { dir, pulseWhile, scope, state, token } = await started();
  pulseWhile(() => true);
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon ignored the stop request (kept ${dir})`,
  });
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(path.join(state, `alive.11.${nonce}`)), true);
});

test("a restart advances a second heartbeat while the original goes quiet", async () => {
  const { daemon, dir, pulse, scope, writers, listen } = await started();
  listen("socks", 22);
  writers.push((ms, running) => {
    if (running) {
      pulse(ms < 250 ? 11 : 22);
    }
  });
  assert.equal(await verdict(daemon), "outlived the worker");
  await assert.rejects(scope.disposeAsync(), /outlived the worker/u);
  assert.ok(existsSync(dir));
});

test("a paused instance resuming after revocation cannot erase its failed verdict", async () => {
  const { daemon, dir, pulseWhile, scope, ticks, writers } = await started();
  pulseWhile((_ms, running) => !running);
  const result = await verdict(daemon);
  assert.equal(ticks.at(-1), 500);
  assert.equal(result, "ignored the stop request");
  writers.length = 0;
  await assert.rejects(scope.disposeAsync(), /ignored the stop request/u);
  assert.equal(await verdict(daemon), result);
  assert.equal(existsSync(dir), true);
});

test("a silent watchdog that only acknowledges revocation outlived the worker", async () => {
  const { dir, scope, markAt, ticks } = await started();
  markAt(950, "revoked.11");
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon outlived the worker (kept ${dir})`,
  });
  assert.equal(ticks.at(-1), 500);
  assert.ok(existsSync(dir));
});

test.each([0, 250, 950])(
  "a watchdog fault at %i ms fails even with quiet heartbeats",
  async (at) => {
    const { dir, scope, markAt, token } = await started();
    const fault = markAt(at, "fault.11");
    await assert.rejects(scope.disposeAsync(), {
      message: `The test daemon reported a watchdog fault (kept ${dir})`,
    });
    assert.equal(existsSync(token), false);
    assert.equal(existsSync(fault), true);
  }
);

test("a prior acknowledgement without a heartbeat reports lease loss", async () => {
  const { dir, scope, state, token } = run();
  writeFileSync(path.join(state, `revoked.22.${nonce}`), nonce);
  await assert.rejects(
    scope.disposeAsync(),
    /lost its lease before shutdown.*missing heartbeat evidence/u
  );
  assert.ok(existsSync(dir));
  assert.equal(existsSync(token), false);
  assert.equal(existsSync(path.join(state, `revoked.22.${nonce}`)), true);
});

test("a replacement stopped by the worker is not blamed for an earlier lease lapse", async () => {
  const {
    advance,
    daemon,
    dir,
    listen,
    pidfile,
    pulse,
    scope,
    state,
    timer,
    writers,
  } = await started();
  advance(5500);
  writeFileSync(path.join(state, `revoked.11.${nonce}`), nonce);
  timer.renew?.();
  pulse(22);
  writeFileSync(pidfile, "22");
  listen("socks", 22);
  writers.push((ms) => {
    if (ms === 5550) {
      pulse(22);
    }
  });
  await daemon.started();
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon lost its lease before shutdown (kept ${dir})`,
  });
  assert.equal(existsSync(path.join(state, `alive.22.${nonce}`)), true);
});

test("a prior acknowledgement does not hide a new one during settlement", async () => {
  const { dir, scope, markAt, pulse, listen } = await started();
  pulse(22);
  listen("socks", 22);
  markAt(0, "revoked.11");
  markAt(50, "revoked.22");
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon lost its lease before shutdown and another instance outlived the worker (kept ${dir})`,
  });
  assert.equal(existsSync(dir), true);
});

test("a brief advance after revocation still fails even if it goes quiet again", async () => {
  const { daemon, dir, pulseWhile, scope } = await started();
  pulseWhile((ms, running) => !running && ms < 700);
  assert.equal(await verdict(daemon), "outlived the worker");
  await assert.rejects(scope.disposeAsync(), /outlived the worker/u);
  assert.ok(existsSync(dir));
});

test("a first-window read failure keeps evidence after a readable second window", async () => {
  const { dir, scope, state, timer, token, writers } = await started();
  const unreadable = path.join(state, `alive.11.${nonce}`);
  rmSync(unreadable);
  mkdirSync(unreadable);
  timer.onStop = () => {
    rmSync(unreadable, { recursive: true });
    writeFileSync(unreadable, `${nonce}:${epoch}`);
  };
  let observedAfter = false;
  writers.push((_ms, running) => {
    observedAfter = !running;
  });
  await assert.rejects(scope.disposeAsync(), {
    message: `The test daemon left unreadable heartbeats or markers (kept ${dir})`,
  });
  assert.equal(observedAfter, true);
  assert.equal(existsSync(token), false);
  assert.equal(
    readFileSync(path.join(state, `alive.11.${nonce}`), "utf-8"),
    `${nonce}:${epoch}`
  );
});

test.each(["180000", "garbage", ""])(
  "invalid heartbeat %j never counts as a clean exit",
  async (value) => {
    const { dir, scope, state, token } = await started();
    writeFileSync(path.join(state, `alive.11.${nonce}`), value);
    await assert.rejects(scope.disposeAsync(), /unreadable heartbeats/u);
    assert.equal(existsSync(token), false);
    assert.equal(existsSync(dir), true);
  }
);

test("disposal after a thrown assertion stops the worker before the guard runs", async () => {
  const { daemon, dir, fail } = failDuringLaunch();
  await assert.rejects(fail(), (error: Error) => {
    assert.ok(error instanceof SuppressedError);
    assert.match(String(error.suppressed), /failed during launch/u);
    assert.match(String(error.error), /outlived the worker/u);
    return true;
  });
  assert.equal(await verdict(daemon), "outlived the worker");
  assert.ok(existsSync(dir));
});

test("a scan failure preserves guard, worker and assertion failures", async () => {
  const order: string[] = [];
  const { dir, fail } = failDuringCleanup(order);
  await assert.rejects(fail(), (error: Error) => {
    assert.deepEqual(failureMessages(error), [
      "exercise failed",
      `The test daemon outlived the worker. worker was force-killed (kept ${dir})`,
      "worker retained the response canary",
    ]);
    return true;
  });
  assert.ok(existsSync(dir));
  assert.deepEqual(order, [
    "stop",
    "worker",
    "postgres",
    "spans",
    "logs",
    "database",
  ]);
});
