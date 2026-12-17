import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import type { Schema } from "effect";

import {
  PINNED_III,
  readReleases,
  resolveIii,
} from "../../../../scripts/engine-binary.ts";
import { offLoopback, poll } from "../../../../scripts/engine-process.ts";
import {
  listenersOn,
  readMarker,
  refusal,
  repoRoot,
} from "../../../../scripts/scratch-engine.ts";
import { evidence } from "./privacy.ts";

const command = (
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) => {
  try {
    return execFileSync(bin, args, {
      cwd,
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: 300_000,
    });
  } catch {
    // Child process errors include captured stdout, which can itself contain the leak.
    throw new Error("Scratch engine command failed");
  }
};

export const scratch = async (
  scope: AsyncDisposableStack,
  settings: Schema.JsonObject
) => {
  const { bin } = await resolveIii(PINNED_III, readReleases(), {
    arch: process.arch,
    platform: process.platform,
    home: homedir(),
    env: {},
  });
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), "gateway-")));
  scope.defer(() => {
    rmSync(cwd, { force: true, recursive: true });
  });
  const env = {
    HOME: cwd,
    PATH: process.env.PATH,
    III_TELEMETRY_ENABLED: "false",
    III_BIN: bin,
  };
  // Run the repository's engine command unchanged with its own marker, .env and data.
  for (const file of ["package.json", "scripts"]) {
    cpSync(path.join(repoRoot, file), path.join(cwd, file), {
      recursive: true,
    });
  }
  symlinkSync(
    path.join(repoRoot, "node_modules"),
    path.join(cwd, "node_modules"),
    "dir"
  );
  const config = path.join(cwd, ".iii", "engine", "config");
  mkdirSync(config, { recursive: true });
  writeFileSync(
    path.join(config, "gateway.yaml"),
    JSON.stringify({
      id: "gateway",
      name: "Gateway",
      description: "Scratch gateway",
      value: settings,
    })
  );
  const engine = (action: string) =>
    command(process.execPath, ["scripts/engine.ts", action], cwd, env);
  scope.defer(() => {
    engine("stop");
  });
  engine("start");
  const marker = readMarker(cwd);
  if (
    !marker ||
    marker.iii !== PINNED_III ||
    refusal(marker.url, cwd, {}) !== undefined
  ) {
    throw new Error("Invalid scratch engine");
  }
  const read = (source: "logs" | "spans") => {
    const id =
      source === "logs" ? "engine::logs::list" : "engine::traces::spans";
    const result = command(
      bin,
      [
        "--no-update-check",
        "call",
        id,
        "limit=10000",
        "--engine",
        marker.url,
        "--no-follow",
      ],
      cwd,
      env
    );
    return evidence(source, result);
  };
  return { cwd, env, read, url: marker.url };
};

export type Scratch = Awaited<ReturnType<typeof scratch>>;

export const launch = async (
  scope: AsyncDisposableStack,
  scratchEngine: Scratch,
  name: string,
  port: number,
  bin: string,
  args: string[],
  extra: NodeJS.ProcessEnv = {}
) => {
  const { cwd, env } = scratchEngine;
  const file = path.join(cwd, `${name}.log`);
  const fd = openSync(file, "a", 0o600);
  const child = spawn(bin, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  const done = once(child, "close");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 10_000);
    try {
      await done;
    } finally {
      clearTimeout(timer);
    }
  };
  scope.defer(stop);
  await once(child, "spawn");
  const { pid } = child;
  const listening = await poll(
    () => {
      if (
        pid === undefined ||
        child.exitCode !== null ||
        child.signalCode !== null
      ) {
        return false;
      }
      return listenersOn(port, pid).includes(pid)
        ? offLoopback([pid]).length === 0
        : undefined;
    },
    100,
    Date.now() + 20_000
  );
  if (listening !== true) {
    throw new Error(`${name} did not open its loopback listener`);
  }
  return { stop, output: () => readFileSync(file, "utf-8") };
};
