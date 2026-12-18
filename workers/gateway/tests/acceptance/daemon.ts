import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { complete, inventory } from "./instances.ts";
import type { Inventory } from "./instances.ts";
import { portResults, probeListeners, probePort } from "./ports.ts";
import type { Probe, Receipt } from "./ports.ts";
import { finishReport } from "./receipt.ts";
import type { WorkerExit } from "./scratch.ts";
import { lsofPath } from "./startup-lsof.ts";

const interval = 50;
const quietMs = 500;
const exitGraceMs = 1000;
const limitMs = 5000;

interface Clock {
  readonly epochMs: () => number;
  readonly every: (ms: number, renew: () => void) => () => void;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void> | void;
}

const realTime: Clock = {
  epochMs: Date.now,
  every: (ms, renew) => {
    const timer = setInterval(renew, ms).unref();
    return () => {
      clearInterval(timer);
    };
  },
  now: () => performance.now(),
  wait: delay,
};

export const publishLease = (token: string, until: number) => {
  const pending = `${token}.next`;
  writeFileSync(pending, JSON.stringify({ until }));
  renameSync(pending, token);
};

const lease = (token: string, clock: Clock) => {
  const publish = () => {
    publishLease(token, clock.epochMs() + 5000);
  };
  publish();
  let failed = false;
  const stop = clock.every(1000, () => {
    try {
      publish();
    } catch {
      // Report a failed renewal through disposal, even if a later one works.
      failed = true;
    }
  });
  return () => {
    stop();
    try {
      rmSync(token, { force: true });
      return { renewed: !failed };
    } catch (error) {
      return { renewed: !failed, revocationError: String(error) };
    }
  };
};

type QuietResult = "quiet" | "settled" | "active" | "unreadable" | "timeout";
const waitForQuiet = async (inspect: Inventory["stopped"], clock: Clock) => {
  const start = clock.now();
  const check = async (since?: number): Promise<QuietResult> => {
    const reading = inspect();
    if (reading.unreadable) {
      return "unreadable";
    }
    const now = clock.now();
    const changedAt = reading.changed ? now : since;
    const quiet = now - (changedAt ?? start) >= quietMs;
    if (now - start >= limitMs) {
      return quiet ? "timeout" : "active";
    }
    if (quiet) {
      return changedAt === undefined ? "quiet" : "settled";
    }
    await clock.wait(interval);
    return await check(changedAt);
  };
  return await check();
};

interface Options {
  port: number;
  httpRequired: boolean;
  worker: () => WorkerExit;
  report: (receipt: Receipt) => string;
  probe?: Probe;
}

const settle = async (
  dir: string,
  seen: Inventory,
  revoke: ReturnType<typeof lease>,
  clock: Clock,
  options: Options,
  timing: { exitedAt: number; ready: boolean }
) => {
  let late = false;
  const inspect = () => {
    const reading = seen.stopped();
    late ||= reading.changed && clock.now() - timing.exitedAt > exitGraceMs;
    return reading;
  };
  inspect();
  const early = new Set(
    [...seen.instances.values()].filter((entry) => entry.revoked)
  );
  const before = await waitForQuiet(inspect, clock);
  const first = inspect();
  // Revoke even after a quiet period. A late start or a resumed watchdog
  // must see the missing token. Watch again before discarding the evidence.
  const { renewed, revocationError } = revoke();
  const after = await waitForQuiet(inspect, clock);
  const second = inspect();
  const { port, probe = probePort } = options;
  const worker = { port, state: await probe("127.0.0.1", port) };
  const observed = inspect();
  const results = await probeListeners([...seen.instances.values()], probe);
  // Record the final inspection and confirm the receipt without another await.
  const final = inspect();
  const entries = [...seen.instances.values()];
  const verdict = () => {
    if (entries.some((entry) => entry.fault)) {
      return "reported a watchdog fault";
    }
    if (final.everUnreadable) {
      return "left unreadable heartbeats or markers";
    }
    if (after === "active") {
      return "ignored the stop request";
    }
    if (before === "timeout" || after === "timeout") {
      const phase = before === "timeout" ? "before" : "after";
      return `missed the quiet deadline ${phase} revocation`;
    }
    const outlived =
      late ||
      entries.some((entry) => entry.revoked && !early.has(entry)) ||
      before === "active" ||
      first.changed ||
      after === "settled" ||
      second.changed ||
      observed.changed ||
      final.changed;
    if (early.size > 0) {
      const later = outlived ? " and another instance outlived the worker" : "";
      return `lost its lease before shutdown${later}`;
    }
    if (!renewed) {
      return "lost its lease during renewal";
    }
    if (outlived) {
      return "outlived the worker";
    }
    return final.vanished.length > 0 ? "lost marker evidence" : "exited";
  };
  const { instances, daemon } = portResults(
    entries,
    options.httpRequired,
    results
  );
  const receipt: Receipt = {
    verdict: verdict(),
    lsofPath,
    unreadable: final.everUnreadable,
    vanished: final.vanished,
    worker: options.worker(),
    pidfile: seen.evidence(),
    instances,
    ports: { worker, daemon },
  };
  if (revocationError !== undefined) {
    receipt.revocationError = revocationError;
  }
  return finishReport(dir, receipt, options.report, final, timing.ready);
};

export const guard = (
  scope: AsyncDisposableStack,
  dir: string,
  state: string,
  options: Options,
  clock: Clock = realTime
) => {
  mkdirSync(state);
  const token = path.join(state, "run.token");
  const revoke = lease(token, clock);
  const seen = inventory(state, options.httpRequired);
  let exitedAt: number | undefined;
  const workerExited = () => {
    exitedAt ??= clock.now();
  };
  let ready = false;
  let startupTimedOut = false;
  let pending: ReturnType<typeof settle> | undefined;
  const finish = async () => {
    pending ??= settle(dir, seen, revoke, clock, options, {
      exitedAt: exitedAt ?? clock.now(),
      ready: ready && !startupTimedOut,
    });
    return await pending;
  };
  let confirmed = false;
  scope.defer(async () => {
    const { failure } = await finish();
    if (failure) {
      throw failure;
    }
    confirmed = true;
  });
  const cleanup = () => {
    if (!confirmed) {
      throw new Error(`Egress shutdown not confirmed (kept ${dir})`);
    }
    rmSync(dir, { recursive: true, force: true });
  };
  const started = async () => {
    ready = false;
    const start = clock.now();
    const check = async (): Promise<void> => {
      if (pending || !existsSync(token)) {
        throw new Error("The test daemon has no run token");
      }
      const { advancing, unreadable, invalid, incomplete, pid, vanished } =
        seen.observeRunning();
      if (vanished.length > 0) {
        throw new Error(`Daemon markers vanished: ${vanished.join(", ")}`);
      }
      if (invalid || unreadable) {
        throw new Error("Invalid daemon listener receipt or heartbeat");
      }
      const entries = [...seen.instances.values()];
      const missingPid = pid === null || seen.unmatched().length > 0;
      const hasEvidence =
        !missingPid &&
        !incomplete &&
        entries.every(
          (entry) => entry.advanced && complete(entry, options.httpRequired)
        ) &&
        [...advancing].some(
          (entry) => entry.pid === pid && !entry.fault && !entry.revoked
        );
      if (clock.now() - start >= limitMs) {
        startupTimedOut = true;
        const reason = hasEvidence
          ? ""
          : ". The test daemon lacks an advancing heartbeat or required listener";
        const missing = missingPid ? ", missing pidfile evidence" : "";
        throw new Error(
          `Test daemon not ready within 5 s (kept ${dir})${reason}${missing}`
        );
      }
      if (hasEvidence) {
        ready = true;
        return;
      }
      await clock.wait(interval);
      await check();
    };
    await check();
  };
  const receipt = async () => {
    const result = await finish();
    return result.receipt;
  };
  return {
    token,
    started,
    receipt,
    cleanup,
    beforeStop: seen.stopping,
    workerExited,
  };
};
