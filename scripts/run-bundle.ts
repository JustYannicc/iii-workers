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

import { Option, Schema } from "effect";
import { registerWorker } from "iii-sdk";

type Client = ReturnType<typeof registerWorker>;

const decodeListing = Schema.decodeUnknownOption(
  Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  })
);

/** The function ids the engine lists, from any worker; empty when it cannot be asked. */
const registered = async (client: Client): Promise<Set<string>> => {
  try {
    const answer: unknown = await client.call({
      function_id: "engine::functions::list",
      // Observer targets and reload hooks are marked internal, which default listings leave out.
      payload: { include_internal: true },
      timeoutMs: 10_000,
    });
    const listed = Option.getOrUndefined(decodeListing(answer));
    return new Set(listed?.functions.map((entry) => entry.function_id));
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

  const deadline = Date.now() + options.seconds * 1000;
  // The ids still missing once the engine lists them all, the deadline passes or the worker ends.
  const waitFor = async (client: Client): Promise<string[]> => {
    const listed = await registered(client);
    const missing = options.expected.filter((id) => !listed.has(id));
    if (missing.length === 0 || Date.now() >= deadline || !running()) {
      return missing;
    }
    await sleep(1000);
    return await waitFor(client);
  };

  let missing: string[] = [...options.expected];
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
    const client = registerWorker(options.engine, {
      enableMetricsReporting: false,
      otel: { enabled: false },
      workerName: `publish-worker-${process.pid}`,
    });
    try {
      missing = await waitFor(client);
    } finally {
      await client.shutdown().catch(() => null);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  if (missing.length === 0) {
    return { stop };
  }
  const ended = running() ? undefined : (child?.exitCode ?? child?.signalCode);
  await stop();
  throw new Error(
    ended === undefined
      ? `${options.name} did not register ${missing.join(", ")} within ${options.seconds}s`
      : `${options.name} exited (${ended}) before registering ${missing.join(", ")}`
  );
};
