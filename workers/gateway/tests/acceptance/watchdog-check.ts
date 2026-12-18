import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { isString } from "effect/Predicate";

import { poll } from "../../../../scripts/engine-process.ts";
import { publishLease } from "./daemon.ts";
import { inventory } from "./instances.ts";
import { checkListener, inspectListener } from "./lsof.ts";
import { engineLsof, lsofPath, startupListener } from "./startup-lsof.ts";
import { checkAtomic, events, program } from "./watchdog-program.ts";
import type { Scenario } from "./watchdog-program.ts";

const noncePattern = /^[a-f0-9]{32}$/u;

const advance = async (
  child: ReturnType<typeof spawn>,
  scenario: Scenario,
  token: string,
  initial: number
) => {
  const dir = path.dirname(token);
  const seen = inventory(dir);
  let first: number | undefined;
  let until = initial;
  const advanced = await poll(
    () => {
      assert.equal(child.exitCode, null, "Watchdog exited during renewal");
      assert.equal(child.signalCode, null);
      const now = Date.now();
      if (until - now < 1000) {
        until = now + 1500;
        publishLease(token, until);
      }
      seen.snapshot();
      const [entry] = seen.instances.values();
      assert.ok(entry?.revoked !== true, "Watchdog revoked a live lease");
      if (!entry?.socks || !entry.http || entry.heartbeat === null) {
        return;
      }
      assert.equal(entry.pid, child.pid);
      assert.ok(entry.intents.has("socks") && entry.intents.has("http"));
      assert.equal(entry.socks.host, "127.0.0.1");
      const beat = entry.heartbeat;
      first ??= beat;
      // Cross the original deadline on a renewed lease before letting it lapse.
      return beat > first && (scenario !== "expiry" || beat > initial)
        ? true
        : undefined;
    },
    25,
    Date.now() + 5000
  );
  assert.ok(advanced, "Heartbeats did not advance");
  return until;
};

const interruptPublication = async (
  dir: string,
  token: string,
  scenario: Scenario,
  active: string
) => {
  if (scenario === "heartbeat fault") {
    // Force the direct fault write too. A directory blocks open even as root.
    mkdirSync(path.join(dir, `.next.fault.${active}`));
    const pending = path.join(dir, `.next.alive.${active}`);
    const blocked = await poll(
      () => {
        try {
          mkdirSync(pending);
          return true;
        } catch (error) {
          // A heartbeat may be between open and rename.
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          ) {
            return;
          }
          throw error;
        }
      },
      25,
      Date.now() + 1000
    );
    assert.ok(blocked, "Could not block heartbeat publication");
  } else if (scenario === "listener direct write") {
    rmSync(token);
  } else if (
    scenario === "direct write" ||
    scenario === "both writes blocked"
  ) {
    mkdirSync(path.join(dir, `.next.revoked.${active}`));
    if (scenario === "both writes blocked") {
      mkdirSync(path.join(dir, `revoked.${active}`));
    }
    rmSync(token);
  }
};

const checkRevocation = (dir: string, instance: string, scenario: Scenario) => {
  const revoked = scenario === "revoked during intent";
  const ack = path.join(dir, `revoked.${instance}`);
  if (scenario === "expiry") {
    checkAtomic(dir, instance);
  }
  if (scenario === "listener direct write") {
    assert.ok(events(dir).includes(`write listening.${instance}.socks`));
  }
  const seen = inventory(dir);
  const snapshot = seen.snapshot();
  assert.equal(snapshot.invalid, false);
  assert.equal(snapshot.unreadable, false);
  assert.equal(snapshot.incomplete, revoked);
  const [entry] = seen.instances.values();
  assert.ok(entry?.revoked === true && entry.heartbeat !== null);
  if (!revoked) {
    assert.ok(entry.socks && entry.http);
  }
  assert.equal(readFileSync(ack, "utf-8"), entry.nonce);
};

const exercise = async (dir: string, scenario: Scenario) => {
  const token = path.join(dir, "run.token");
  const initial = Date.now() + 1500;
  publishLease(token, initial);
  const startup =
    scenario === "startup fault" ||
    scenario === "listener fault" ||
    scenario === "intent fault";
  const revoked = scenario === "revoked during intent";
  const child = spawn("python3", ["-I", "-c", program(token, scenario)], {
    cwd: dir,
    env: { PATH: process.env.PATH },
    stdio: "ignore",
  });
  child.unref();
  await once(child, "spawn");
  const until =
    startup || revoked
      ? initial
      : await advance(child, scenario, token, initial);
  const marker = (name: string) =>
    readdirSync(dir).find((file) => file.startsWith(`${name}.${child.pid}.`));
  const active = marker("alive")?.slice("alive.".length);
  if (!startup && !revoked) {
    assert.ok(active !== undefined);
    await interruptPublication(dir, token, scenario, active);
  }
  const exited = await poll(
    () => {
      assert.equal(child.signalCode, null);
      if (scenario === "expiry" && marker("revoked") !== undefined) {
        assert.ok(Date.now() >= until, "Watchdog acknowledged before expiry");
      }
      return child.exitCode ?? undefined;
    },
    25,
    Date.now() + 5000
  );
  assert.notEqual(exited, undefined, "Watchdog did not exit on its own");
  const instance =
    active ??
    marker("alive")?.slice("alive.".length) ??
    marker("fault")?.slice("fault.".length);
  assert.ok(instance !== undefined);
  const ack = path.join(dir, `revoked.${instance}`);
  const fault = path.join(dir, `fault.${instance}`);
  if (scenario === "intent fault" || revoked) {
    assert.ok(
      !events(dir).includes("bind"),
      "Bound after failed intent or revocation"
    );
    assert.equal(Boolean(marker("intent")), revoked);
    assert.equal(marker("listening"), undefined);
  }
  if (
    startup ||
    scenario === "heartbeat fault" ||
    scenario === "both writes blocked"
  ) {
    assert.equal(exited, 1);
    const writer = readFileSync(fault, "utf-8");
    assert.match(writer, noncePattern);
    assert.equal(instance, `${child.pid}.${writer}`);
    if (scenario !== "both writes blocked") {
      assert.equal(existsSync(ack), false);
      assert.equal(existsSync(token), true);
    }
    return;
  }
  assert.equal(exited, 0);
  assert.equal(existsSync(fault), false);
  assert.ok(
    existsSync(ack),
    "Watchdog exited without acknowledging revocation"
  );
  checkRevocation(dir, instance, scenario);
};

const checkScenario = async (scenario: Scenario) => {
  const dir = mkdtempSync(path.join(tmpdir(), "watchdog-"));
  try {
    await exercise(dir, scenario);
  } catch (error) {
    throw new Error(`Watchdog check failed during ${scenario} (kept ${dir})`, {
      cause: error,
    });
  }
  rmSync(dir, { recursive: true });
};

const checkEngineProbe = async (port: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), "lsof-"));
  try {
    const probe = engineLsof(dir);
    const run = async (...args: string[]) => {
      const listing = ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", ...args];
      const child = spawn(probe.wrapper, listing, {
        env: { PATH: probe.path },
        stdio: "ignore",
      });
      await once(child, "close");
      return child.exitCode;
    };
    assert.equal(await run(), 0);
    probe.verify();
    assert.equal(await run("-r1"), 2);
    assert.throws(probe.verify, /Inconclusive/u);
  } finally {
    rmSync(dir, { recursive: true });
  }
};

const checkListeningPort = async () => {
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && !isString(address));
    assert.equal(startupListener(process.pid, address.port), true);
    await checkEngineProbe(address.port);
    assert.equal(await checkListener(address.port), "occupied");
    // +r repeats until no matches remain. Releasing the socket after the
    // first listing lets this child finish even if the timeout is broken.
    const { child, result } = inspectListener(address.port, ["+r1"], 100);
    let closed = false;
    child.once("close", () => {
      closed = true;
    });
    child.stdout.once("data", () => {
      server.close();
    });
    assert.equal(await result, "inconclusive");
    assert.ok(path.isAbsolute(child.spawnfile));
    assert.equal(child.spawnfile, lsofPath);
    assert.ok(closed, "lsof timeout returned before close");
    assert.equal(child.signalCode, "SIGKILL", "lsof survived its timeout");
  } finally {
    if (server.listening) {
      await server[Symbol.asyncDispose]();
    }
  }
};

export const checkWatchdog = async () => {
  await checkListeningPort();
  await checkScenario("expiry");
  await checkScenario("intent fault");
  await checkScenario("revoked during intent");
  await checkScenario("listener direct write");
  await checkScenario("listener fault");
  await checkScenario("direct write");
  await checkScenario("both writes blocked");
  await checkScenario("startup fault");
  await checkScenario("heartbeat fault");
};

if (import.meta.main) {
  await checkWatchdog();
  process.stdout.write(
    "Watchdog check passed: lsof on a held listener, startup lsof timeout, lsof timeout and close, renewal, expiry, atomic publication, intent fault, revocation before bind, direct write, failed writes, startup fault, heartbeat fault, listener receipt, listener direct write and listener fault\n"
  );
}
