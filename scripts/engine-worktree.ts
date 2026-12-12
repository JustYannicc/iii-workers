// What `pnpm engine` writes beside its engine: the worktree's .env, the loopback settings in the
// configuration worker's stored entries, and the lock that keeps one `pnpm engine` at a time.
import {
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { loopbackSettings, nextEnv, settingsFile } from "./engine-files.ts";
import { readText, systemProbes } from "./scratch-engine.ts";

/**
 * Writes `text` beside `file` and renames it over: a reader never sees half a file, and a link at
 * `file` is swapped out, never written through. The temporary name does not end in `.yaml`, so a
 * watcher of `*.yaml` files does not read it.
 */
const replaceFile = (file: string, text: string, mode?: number) => {
  const temporary = `${file}.engine-${process.pid}`;
  writeFileSync(temporary, text, mode === undefined ? {} : { mode });
  renameSync(temporary, file);
};

/** Points the worktree's .env at `url`, and says what it did with the old one. */
export const writeEnv = (root: string, url: string): string => {
  const envPath = path.join(root, ".env");
  let wasLink = false;
  try {
    wasLink = lstatSync(envPath).isSymbolicLink();
  } catch {
    // No .env yet.
  }
  const old = readText(envPath);
  const { carried, dropped, text } = nextEnv(old ?? "", url);
  replaceFile(envPath, text, 0o600);
  const kept = [
    carried.length > 0 ? `, carrying over ${carried.join(", ")}` : "",
    dropped.length > 0
      ? `; ${dropped.join(", ")} left out, since it is for one command only`
      : "",
  ].join("");
  if (wasLink) {
    return `.env was a link to another file, left as it was; .env is now a plain file of its own${kept}.`;
  }
  return `.env ${old === undefined ? "written" : "now points at the scratch engine"}${kept}.`;
};

/**
 * Puts the loopback settings into the configuration worker's stored entries for http and storage
 * under `dir`, where they exist: before compose starts (a restart), and once the workers have
 * written them (the first start; the configuration worker reloads them, the same values the
 * workers already run on).
 */
export const storeLoopback = (dir: string, httpPort: number): void => {
  for (const [id, settings] of Object.entries(loopbackSettings(httpPort))) {
    const file = path.join(dir, "config", `${id}.yaml`);
    const old = readText(file);
    if (old !== undefined) {
      replaceFile(file, settingsFile(old, settings));
    }
  }
};

const lockOf = (dir: string) => path.join(dir, "engine.lock");

/** One `pnpm engine` at a time per worktree; a lock whose holder is gone is taken over. */
export const takeLock = (dir: string): void => {
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(lockOf(dir), String(process.pid), { flag: "wx" });
    return;
  } catch {
    // Held, or left behind.
  }
  const holder = Number(readText(lockOf(dir)));
  if (Number.isInteger(holder) && holder > 0 && systemProbes.alive(holder)) {
    throw new Error(
      `Another \`pnpm engine\` (pid ${holder}) is starting or stopping this worktree's engine.`
    );
  }
  writeFileSync(lockOf(dir), String(process.pid));
};

export const releaseLock = (dir: string): void => {
  rmSync(lockOf(dir), { force: true });
};
