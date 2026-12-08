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

import { field } from "./registry.ts";

type Client = ReturnType<typeof registerWorker>;

/** The function ids the engine lists, from any worker; empty when it cannot be asked. */
const registered = async (client: Client): Promise<Set<string>> => {
  try {
    const answer: unknown = await client.call({
      function_id: "engine::functions::list",
      // Observer targets and reload hooks are marked internal, which default listings leave out.
      payload: { include_internal: true },
      timeoutMs: 10_000,
    });
    const listed = field(answer, "functions");
    return new Set(
      (Array.isArray(listed) ? listed : []).flatMap((entry: unknown) => {
        const id = field(entry, "function_id");
        return typeof id === "string" ? [id] : [];
      })
    );
  } catch {
    return new Set();
  }
};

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

  let missing = [...options.expected];
  try {
    execFileSync("tar", ["-xzf", options.tarball, "-C", folder]);
    child = spawn(process.execPath, ["dist/index.js"], {
      cwd: folder,
      env: {
        ...process.env,
        III_URL: options.engine,
        III_WORKER_NAME: options.name,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    const deadline = Date.now() + options.seconds * 1000;
    const client = registerWorker(options.engine, {
      enableMetricsReporting: false,
      otel: { enabled: false },
      workerName: `publish-worker-${process.pid}`,
    });
    try {
      while (Date.now() < deadline && running()) {
        // oxlint-disable-next-line no-await-in-loop -- one question at a time, until the answer is complete
        const listed = await registered(client);
        missing = options.expected.filter((id) => !listed.has(id));
        if (missing.length === 0) {
          return { stop };
        }
        // oxlint-disable-next-line no-await-in-loop -- waiting is the point
        await sleep(1000);
      }
    } finally {
      await client.shutdown().catch(() => null);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  const ended = running() ? undefined : (child?.exitCode ?? child?.signalCode);
  await stop();
  throw new Error(
    ended === undefined
      ? `${options.name} did not register ${missing.join(", ")} within ${options.seconds}s`
      : `${options.name} exited (${ended}) before registering ${missing.join(", ")}`
  );
};
