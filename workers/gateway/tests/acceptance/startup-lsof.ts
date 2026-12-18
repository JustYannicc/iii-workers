#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const findLsof = () => {
  for (const dir of process.env.PATH?.split(path.delimiter) ?? []) {
    const file = path.resolve(dir, "lsof");
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) {
        return realpathSync(file);
      }
    } catch {
      // Continue past missing or inaccessible PATH entries.
    }
  }
  return null;
};

// The engine runs a copy of this file as its wrapper. Use the same executable
// there without searching the wrapper's modified PATH again.
export const lsofPath = import.meta.main
  ? readlinkSync(path.join(import.meta.dirname, "native-lsof"))
  : findLsof();

export const requireLsof = () => {
  if (lsofPath === null) {
    throw new Error("No executable lsof on PATH");
  }
  return lsofPath;
};

const list = (args: string[]) =>
  spawnSync(requireLsof(), args, {
    env: { PATH: process.env.PATH },
    encoding: "utf-8",
    timeout: 3000,
    killSignal: "SIGKILL",
  });

// One listing checks both readiness and the worker's other interfaces.
export const startupListener = (pid: number, port: number) => {
  const result = list([
    "-nP",
    "-a",
    "-p",
    String(pid),
    "-iTCP",
    "-sTCP:LISTEN",
    "-Fpn",
  ]);
  const { status, stdout, stderr } = result;
  if (!result.error && stderr === "") {
    if (status === 1 && stdout === "") {
      return;
    }
    if (status === 0 && stdout.startsWith(`p${pid}\n`)) {
      const names = stdout.split("\n").filter((line) => line.startsWith("n"));
      if (names.some((name) => !name.startsWith("n127.0.0.1:"))) {
        return false;
      }
      return names.includes(`n127.0.0.1:${port}`) || undefined;
    }
  }
  throw new Error("Inconclusive startup lsof check");
};

// The scratch engine command invokes lsof internally and treats some errors
// as empty listings. Give only that command a bounded lsof on its PATH and
// preserve a timeout even if its next poll succeeds.
export const engineLsof = (cwd: string) => {
  const bin = path.join(realpathSync(cwd), "bin");
  const failure = path.join(bin, "inconclusive");
  mkdirSync(bin);
  symlinkSync(requireLsof(), path.join(bin, "native-lsof"));
  writeFileSync(path.join(bin, "lsof.ts"), readFileSync(import.meta.filename), {
    mode: 0o700,
  });
  const wrapper = path.join(bin, "lsof");
  symlinkSync("lsof.ts", wrapper);
  return {
    wrapper,
    path: `${bin}${path.delimiter}${process.env.PATH}`,
    verify: () => {
      if (existsSync(failure)) {
        throw new Error("Inconclusive scratch engine lsof check");
      }
    },
  };
};

if (import.meta.main) {
  const result = list(process.argv.slice(2));
  if (
    result.error ||
    result.signal ||
    result.status === null ||
    result.status > 1
  ) {
    writeFileSync(path.join(import.meta.dirname, "inconclusive"), "");
    process.exitCode = 2;
  } else {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.status;
  }
}
