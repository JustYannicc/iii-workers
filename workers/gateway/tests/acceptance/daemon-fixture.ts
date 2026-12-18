import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished } from "vitest";

import { guard } from "./daemon.ts";
import { captureExit } from "./exits.ts";
import type { Kind } from "./instances.ts";
import type { Probe, Receipt } from "./ports.ts";
import { registerScans } from "./privacy.ts";
import { writeReceipt } from "./receipt.ts";
import { registerStop } from "./scratch.ts";
import type { WorkerExit } from "./scratch.ts";

interface Timer {
  period?: number;
  renew?: () => void;
  onStop?: () => void;
}

export const epoch = 1_800_000_000_000;
export const nonce = "a".repeat(32);
export const clean: WorkerExit = {
  code: 0,
  signal: null,
  sentTerm: true,
  forced: false,
};
interface Setup {
  dir?: string;
  afterWrite?: (file: string, dir: string) => void;
  leavePidfile?: boolean;
  httpRequired?: boolean;
  probe?: Probe;
  port?: number;
  initial?: number;
  worker?: () => WorkerExit;
}
const free: Probe = () => "free";
export const run = (setup: Setup = {}, scope = new AsyncDisposableStack()) => {
  const dir = setup.dir ?? mkdtempSync(path.join(tmpdir(), "daemon-test-"));
  const evidence = `${dir}.egress.json`;
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(evidence, { force: true });
  });
  const state = path.join(dir, "inference");
  const token = path.join(state, "run.token");
  let elapsed = setup.initial ?? 0;
  const pulse = (pid: number, writer = nonce) => {
    writeFileSync(
      path.join(state, `alive.${pid}.${writer}`),
      `${writer}:${epoch + elapsed}`
    );
  };
  const intent = (kind: Kind, pid = 11, writer = nonce) => {
    const file = path.join(state, `intent.${pid}.${writer}.${kind}`);
    writeFileSync(file, writer);
    return file;
  };
  const listen = (
    kind: Kind,
    pid = 11,
    writer = nonce,
    port = 8001,
    host = "127.0.0.1"
  ) => {
    intent(kind, pid, writer);
    const file = path.join(state, `listening.${pid}.${writer}.${kind}`);
    writeFileSync(
      file,
      JSON.stringify({
        pid,
        nonce: writer,
        kind,
        port,
        host,
        at: epoch + elapsed,
      })
    );
    return file;
  };
  const ticks: number[] = [];
  const writers: ((ms: number, running: boolean) => void)[] = [];
  const markAt = (ms: number, name: string, writer = nonce) => {
    const file = path.join(state, `${name}.${writer}`);
    const publish = (now: number) => {
      if (now === ms) {
        writeFileSync(file, writer);
      }
    };
    publish(elapsed);
    writers.push(publish);
    return file;
  };
  const pulseWhile = (active: (ms: number, running: boolean) => boolean) => {
    writers.push((ms, running) => {
      if (active(ms, running)) {
        pulse(11);
      }
    });
  };
  const timer: Timer = {};
  const advance = (ms: number) => {
    elapsed += ms;
    if (timer.period !== undefined && elapsed % timer.period === 0) {
      timer.renew?.();
    }
  };
  const reports: Receipt[] = [];
  const owned = guard(
    scope,
    dir,
    state,
    {
      port: setup.port ?? 8000,
      httpRequired: setup.httpRequired ?? false,
      worker: setup.worker ?? (() => clean),
      probe: setup.probe ?? free,
      report: (receipt) => {
        writeReceipt(evidence, receipt);
        setup.afterWrite?.(evidence, dir);
        reports.push(receipt);
        return evidence;
      },
    },
    {
      epochMs: () => epoch + elapsed,
      every: (ms, renew) => {
        timer.period = ms;
        timer.renew = renew;
        return () => {
          delete timer.renew;
          timer.onStop?.();
        };
      },
      now: () => elapsed,
      wait: (ms) => {
        advance(ms);
        const running = existsSync(token);
        if (running) {
          ticks.push(elapsed);
        }
        for (const write of writers) {
          write(elapsed, running);
        }
      },
    }
  );
  const pidfile = path.join(state, "tailscaled.pid");
  writeFileSync(pidfile, "11");
  let stopped = false;
  const stop = () => {
    if (!stopped) {
      owned.beforeStop();
      if (setup.leavePidfile !== true) {
        rmSync(pidfile, { force: true });
      }
      owned.workerExited();
      stopped = true;
    }
  };
  scope.defer(stop);
  const daemon = {
    ...owned,
    receipt: async () => {
      stop();
      return await owned.receipt();
    },
  };
  return {
    advance,
    intent,
    pidfile,
    daemon,
    dir,
    evidence,
    listen,
    reports,
    markAt,
    pulse,
    pulseWhile,
    scope,
    state,
    stop,
    ticks,
    timer,
    token,
    writers,
  };
};

export const started = async (
  setup: Setup = {},
  scope?: AsyncDisposableStack
) => {
  const rig = run({ ...setup, initial: -50 }, scope);
  rig.pulse(11);
  rig.listen("socks");
  rig.pulseWhile((ms) => ms === 0);
  await rig.daemon.started();
  return rig;
};

export const failDuringLaunch = () => {
  const { daemon, dir, listen, pulse, scope, writers } = run();
  listen("socks");
  let stopped = false;
  writers.push((_ms, running) => {
    assert.equal(stopped, true);
    if (running) {
      pulse(11);
    }
  });
  const fail = async () => {
    await using resources = scope;
    resources.defer(() => {
      stopped = true;
    });
    pulse(11);
    assert.fail("failed during launch");
  };
  return { daemon, dir, fail };
};

export const failDuringCleanup = (order: string[]) => {
  const read = (source: string) => () => {
    order.push(source);
    return source === "worker" ? "sample response" : "";
  };
  const resources = new AsyncDisposableStack();
  resources.defer(() => {
    order.push("database");
  });
  registerScans(
    resources,
    {
      logs: read("logs"),
      spans: read("spans"),
      postgres: read("postgres"),
      worker: read("worker"),
    },
    { response: "sample response" }
  );
  const { workerExit, recordExit } = captureExit();
  const { dir, markAt, listen, pulse } = run({ worker: workerExit }, resources);
  listen("socks");
  pulse(11);
  const forced = Promise.resolve<WorkerExit>({
    code: null,
    signal: "SIGKILL",
    sentTerm: true,
    forced: true,
  });
  registerStop(
    resources,
    async () => {
      order.push("stop");
      return await forced;
    },
    recordExit
  );
  markAt(50, "revoked.11");
  const fail = async () => {
    await using scope = resources;
    assert.fail("exercise failed");
  };
  return { dir, fail };
};

export const failureMessages = (error: Error): string[] => {
  if (error instanceof SuppressedError) {
    assert.ok(error.suppressed instanceof Error);
    assert.ok(error.error instanceof Error);
    return [
      ...failureMessages(error.suppressed),
      ...failureMessages(error.error),
    ];
  }
  return [error.message];
};
