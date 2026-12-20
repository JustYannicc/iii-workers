// Run a packed bundle the way iii runs it, connected to an engine, until every function its
// contracts declare is registered there. The registry reads a worker's functions from the engine
// it is connected to, so publishing from a half-started worker would publish half its API.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

import {
  assertAvailable,
  decodeWorkers,
  decodeListing,
  registrationCheck,
} from "./registration.ts";

type Client = ReturnType<typeof registerWorker>;

export interface Running {
  readonly stop: () => Promise<void>;
}

/**
 * Unpack `tarball` into a folder of its own, start `scripts.start` there as `name`, and wait until
 * the engine lists every id in `expected`. Fails, with the worker stopped, when one is missing
 * after `seconds`: a worker that cannot start where it is published from is not published.
 */
export const runBundle = async (options: {
  readonly tarball: string;
  readonly name: string;
  readonly engine: string;
  readonly expected: readonly string[];
  readonly seconds: number;
}): Promise<Running> => {
  const folder = mkdtempSync(path.join(tmpdir(), `${options.name}-`));
  let child: ChildProcess | undefined;
  const running = () =>
    child !== undefined && child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    if (child !== undefined && running()) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(10_000, undefined, { ref: false })]);
      child.kill("SIGKILL");
    }
    rmSync(folder, { force: true, recursive: true });
  };

  const deadline = Date.now() + options.seconds * 1000;
  const check = registrationCheck(options.name, options.expected);
  const waitFor = async (client: Client): Promise<void> => {
    const answer = await client
      .call({
        function_id: "engine::functions::list",
        payload: { include_internal: true },
        timeoutMs: 10_000,
      })
      .then(decodeListing)
      .catch(() => null);
    const { missing, ready } = check(answer);
    if (!running()) {
      throw new Error(
        `${options.name} exited (${child?.exitCode ?? child?.signalCode}) before registration completed`
      );
    }
    if (ready) {
      return;
    }
    if (Date.now() >= deadline) {
      const reason =
        missing.length === 0
          ? "registrations did not stabilize"
          : `missing ${missing.join(", ")}`;
      throw new Error(`${options.name} after ${options.seconds}s: ${reason}`);
    }
    await sleep(500);
    await waitFor(client);
  };

  try {
    execFileSync("tar", ["-xzf", options.tarball, "-C", folder]);
    const client = registerWorker(options.engine, {
      enableMetricsReporting: false,
      otel: { enabled: false },
      workerName: `publish-worker-${process.pid}`,
    });
    try {
      assertAvailable(
        options.name,
        await client
          .call({
            function_id: "engine::workers::list",
            payload: {},
            timeoutMs: 10_000,
          })
          .then(decodeWorkers)
      );
      child = spawn(process.execPath, ["dist/index.js"], {
        cwd: folder,
        env: {
          ...process.env,
          III_URL: options.engine,
          III_WORKER_NAME: options.name,
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      await waitFor(client);
    } finally {
      await client.shutdown().catch(() => null);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return { stop };
};
