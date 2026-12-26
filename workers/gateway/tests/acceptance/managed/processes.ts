import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
// Processes the harness starts. Each is signalled only through the PID recorded
// when it was spawned; nothing is ever signalled by name or pattern.
import { setTimeout as delay } from "node:timers/promises";

import steps from "./steps.json" with { type: "json" };

export const nodeBin = process.execPath;

export interface Owned {
  readonly name: string;
  readonly pid: number;
  readonly child: ChildProcess;
  readonly log: string;
  readonly output: () => string;
  readonly running: () => boolean;
  readonly signal: (sig: NodeJS.Signals) => boolean;
  readonly stop: () => Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    forced: boolean;
    requested: boolean;
  }>;
}

export const owned: Owned[] = [];

export const start = async (
  name: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; log: string }
): Promise<Owned> => {
  const fd = openSync(options.log, "a", 0o600);
  const child = spawn(nodeBin, [...args, `--statedir=${options.log}`], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  await once(child, "spawn");
  const { pid } = child;
  if (pid === undefined) {
    throw new Error(`${name} did not start`);
  }
  const closed = once(child, "close");
  const running = () => child.exitCode === null && child.signalCode === null;
  let forced = false;
  let requested = false;
  let killed = false;
  const process: Owned = {
    name,
    pid,
    child,
    log: options.log,
    output: () => readFileSync(options.log, "utf-8"),
    running,
    signal: (sig) => {
      const sent = running() && child.kill(sig);
      if (sig === "SIGKILL" && sent) {
        killed = true;
      }
      return sent;
    },
    stop: async () => {
      if (!requested && !killed && running()) {
        // A stopped process cannot handle SIGTERM until it continues.
        child.kill("SIGCONT");
        requested = child.kill("SIGTERM");
      }
      const timer = setTimeout(() => {
        if (running()) {
          forced = child.kill("SIGKILL");
        }
      }, 15_000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
      return {
        code: child.exitCode,
        signal: child.signalCode,
        forced,
        requested,
      };
    },
  };
  owned.push(process);
  return process;
};

export const stopAll = async () => {
  // Reverse startup order so dependencies remain available during shutdown.
  const results: Record<string, Awaited<ReturnType<Owned["stop"]>>> = {};
  const stopNext = async (index: number): Promise<void> => {
    const child = owned[index];
    if (child) {
      results[`${child.name}#${child.pid}`] = await child.stop();
      await stopNext(index - 1);
    }
  };
  await stopNext(owned.length - 1);
  return results;
};

// Public CI output may name a step, so a wait takes only a name of steps.json.
export type Step = keyof typeof steps;

/** A wait that ended without its condition. */
export class WaitFailedError extends Error {
  readonly step: Step;
  constructor(step: Step, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WaitFailedError";
    this.step = step;
  }
}

/** The step a failure comes from, also when a drill wrapped it in its own error. */
export const failedStep = (error: Error): Step | undefined => {
  if (error instanceof WaitFailedError) {
    return error.step;
  }
  return error.cause instanceof Error ? failedStep(error.cause) : undefined;
};

export const until = async <A>(
  step: Step,
  probe: () => Promise<A | undefined> | A | undefined,
  ms: number,
  every = 250
): Promise<A> => {
  const deadline = Date.now() + ms;
  const attempt = async () => {
    try {
      return await probe();
    } catch (error) {
      if (error instanceof WaitFailedError) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : "probe failed";
      throw new WaitFailedError(
        step,
        `${reason} (waiting for ${steps[step]})`,
        {
          cause: error,
        }
      );
    }
  };
  // External workers advertise readiness over HTTP or SQL.
  const read = async (): Promise<A> => {
    const value = await attempt();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() >= deadline) {
      throw new WaitFailedError(step, `timed out waiting for ${steps[step]}`);
    }
    await delay(every);
    return await read();
  };
  return await read();
};

export const sleep = async (ms: number) => {
  await delay(ms);
};
