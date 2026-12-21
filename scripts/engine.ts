// A scratch iii engine for this worktree, the one proofs run on: the pinned iii, in .iii/engine,
// on a free loopback port, with state, storage (one local bucket), configuration and http.
//   pnpm engine                      # start it, or say it runs; writes III_URL into .env
//   pnpm engine --with cron          # also add a stock worker (compose::add), until the next stop
//   pnpm engine status
//   pnpm engine stop                 # stops the engine and its workers, frees the port
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { SCRATCH_BUCKET, composeFile } from "./engine-files.ts";
import {
  addWorkers,
  cleanEnv,
  composePath,
  composeStatus,
  dir,
  iiiBin,
  iiiVersion,
  minorOf,
  ours,
  pinnedIii,
  prepareIii,
  stopProject,
} from "./engine-iii.ts";
import { freePort, offLoopback, poll, portFree } from "./engine-process.ts";
import { startIiiEngine } from "./engine-start.ts";
import {
  releaseLock,
  storeLoopback,
  takeLock,
  writeEnv,
} from "./engine-worktree.ts";
import {
  RESERVED_PORT,
  listenersOn,
  markerPath,
  readMarker,
  readText,
  refusal,
  repoRoot,
  systemProbes,
} from "./scratch-engine.ts";
import type { Marker } from "./scratch-engine.ts";
import { linuxIdentity } from "./scratch-linux.ts";

const root = repoRoot;
const logFile = path.join(dir, "compose.log");

const say = (line: string) => {
  process.stdout.write(`${line}\n`);
};

const logTail = () =>
  (readText(logFile) ?? "").split("\n").slice(-25).join("\n");

const report = (marker: Marker, already: boolean) => {
  say(
    [
      `${already ? "Already running" : "Started"}: scratch engine iii ${marker.iii} in ${path.relative(root, dir)} (engine pid ${marker.pid}).`,
      `III_URL=${marker.url}`,
      `http on http://127.0.0.1:${marker.httpPort}; storage bucket "${SCRATCH_BUCKET}" on local disk.`,
      "Stop it with `pnpm engine stop`.",
    ].join("\n")
  );
};

/** The engine's pid once it listens and every container is ready; 0 once compose died or one failed. */
const waitUntilUp = async (composePid: number, url: string, port: number) =>
  await poll(
    () => {
      if (!systemProbes.alive(composePid)) {
        return 0;
      }
      const engine = ours()?.find((each) => each.kind === "engine")?.pid;
      const listening =
        engine !== undefined && listenersOn(port, engine).includes(engine);
      const state = listening ? composeStatus(url) : "waiting";
      if (state === "failed") {
        return 0;
      }
      return state === "ready" ? engine : undefined;
    },
    500,
    Date.now() + 240_000
  );

const launch = async (
  version: string,
  previousPort: number | undefined
): Promise<Marker> => {
  const port =
    previousPort !== undefined && (await portFree(previousPort))
      ? previousPort
      : await freePort([]);
  const httpPort = await freePort([port]);
  const url = `ws://127.0.0.1:${port}`;
  writeFileSync(composePath, composeFile(port, httpPort));
  storeLoopback(dir, httpPort);
  const log = openSync(logFile, "w");
  const child = startIiiEngine(
    iiiBin(),
    ["--no-update-check", "compose", "--up"],
    {
      cwd: dir,
      detached: true,
      env: cleanEnv,
      stdio: ["ignore", log, log],
    }
  );
  closeSync(log);
  child.unref();
  const pid =
    child.pid === undefined ? 0 : await waitUntilUp(child.pid, url, port);
  if (child.pid === undefined || pid === undefined || pid === 0) {
    const stopped = await stopProject();
    throw new Error(
      `The scratch engine did not come up${stopped ? "" : ", and some of it is still running (see `iii ps`; `pnpm engine stop` clears it)"}. ${path.relative(root, logFile)} ends:\n${logTail()}`
    );
  }
  storeLoopback(dir, httpPort);
  let marker: Marker = {
    composePid: child.pid,
    httpPort,
    iii: version,
    pid,
    port,
    startedAt: new Date().toISOString(),
    url,
  };
  if (process.platform === "linux") {
    try {
      marker = { ...marker, linux: linuxIdentity(iiiBin(), pid, child.pid) };
    } catch (error) {
      const stopped = await stopProject();
      throw new Error(
        stopped
          ? "Could not identify the scratch engine on Linux"
          : "Could not identify or stop the scratch engine on Linux",
        { cause: error }
      );
    }
  }
  writeFileSync(markerPath(root), `${JSON.stringify(marker, null, 2)}\n`);
  return marker;
};

const start = async (workers: readonly string[]) => {
  const version = pinnedIii();
  // Throws, saying so, when lsof is missing: neither readiness nor the check works without it.
  listenersOn(RESERVED_PORT);
  const previous = readMarker(root);
  // An engine of another minor than the pinned iii is replaced, not reused.
  const running =
    previous !== undefined &&
    minorOf(previous.iii) === minorOf(version) &&
    refusal(previous.url, root, {}) === undefined;
  if (!running) {
    // Whatever a dead, interrupted or half-started engine left here goes before a new one starts.
    rmSync(markerPath(root), { force: true });
    if (!(await stopProject())) {
      throw new Error(
        "Processes of an earlier scratch engine here would not stop; see `iii ps`."
      );
    }
  }
  const marker =
    running && previous !== undefined
      ? previous
      : await launch(version, previous?.port);
  say(writeEnv(root, marker.url));
  if (workers.length > 0) {
    say(await addWorkers(marker.url, workers));
  }
  if (running && composeStatus(marker.url) !== "ready") {
    say(
      `Some of its workers are not ready: \`iii compose logs --engine ${marker.url}\` says why.`
    );
  }
  report(marker, running);
  const processes = ours();
  if (processes === null) {
    throw new Error(
      "`iii ps --json` could not be read, so its listeners are unchecked: see `iii ps`."
    );
  }
  const exposed = offLoopback(processes.map((each) => each.pid));
  if (exposed.length > 0) {
    throw new Error(
      `Listening beyond 127.0.0.1 (pid address): ${exposed.join(", ")}. A worker added with --with listens on its own default host: set it to 127.0.0.1 in its settings (configuration::set), or \`pnpm engine stop\`.`
    );
  }
};

const stop = async () => {
  // Any iii stops it: a pin that moved since it started must not keep it running.
  iiiVersion();
  const marker = readMarker(root);
  if (marker === undefined && ours()?.length === 0) {
    say("No scratch engine in this worktree.");
    return;
  }
  if (
    !(await stopProject()) ||
    (marker !== undefined &&
      systemProbes.alive(marker.pid) &&
      systemProbes.engineOf(marker.pid, root))
  ) {
    throw new Error("The scratch engine did not stop; see `iii ps`.");
  }
  rmSync(markerPath(root), { force: true });
  const port =
    marker !== undefined && (await portFree(marker.port))
      ? `, and port ${marker.port} is free`
      : "";
  say(`Stopped: iii ps lists none of its processes${port}.`);
};

const status = () => {
  const marker = readMarker(root);
  if (marker === undefined) {
    say(
      (ours()?.length ?? 0) > 0
        ? "An interrupted start left processes running here; `pnpm engine` or `pnpm engine stop` clears them."
        : "No scratch engine in this worktree. Start one with `pnpm engine`."
    );
    return;
  }
  const reason = refusal(marker.url, root, {});
  if (reason === undefined) {
    report(marker, true);
  } else {
    say(`Not running: ${reason}. \`pnpm engine\` starts it again.`);
  }
};

const run = async (args: readonly string[]) => {
  const command =
    args[0] === undefined || args[0] === "--with" ? "start" : args[0];
  if (command !== "start" && command !== "stop" && command !== "status") {
    throw new Error(
      "usage: pnpm engine [start] [--with <stock-worker>]... | status | stop"
    );
  }
  const downloaded = await prepareIii();
  if (downloaded !== undefined) {
    say(downloaded);
  }
  if (command === "status") {
    status();
    return;
  }
  const workers = args.flatMap((arg, index) => {
    if (arg !== "--with") {
      return [];
    }
    const worker = args[index + 1];
    if (worker === undefined) {
      throw new Error("--with needs a stock worker's name");
    }
    return [worker];
  });
  takeLock(dir);
  try {
    await (command === "stop" ? stop() : start(workers));
  } finally {
    releaseLock(dir);
  }
};

try {
  await run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
}
