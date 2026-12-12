// What `pnpm engine` asks the iii binary: its version, the processes of this worktree's compose
// project (`iii ps`), stopping them (`iii kill --compose`), whether they are ready
// (`compose::status`), and adding stock workers (`compose::add`). Failures are thrown as Errors
// whose message says what to do.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { composeState, poll, projectProcesses } from "./engine-process.ts";
import { engineDir, repoRoot } from "./scratch-engine.ts";
import { isRecord, text } from "./worker-shape.ts";

export const dir = engineDir(repoRoot);
export const composePath = path.join(dir, "worker-compose.yaml");
export const bin = process.env.III_BIN ?? "iii";
// Compose prefers III_URL over the compose file's engine; it must only ever see its own.
const { III_URL: _ignored, ...withoutUrl } = process.env;
export const cleanEnv = withoutUrl;

const rootPackage: unknown = JSON.parse(
  readFileSync(path.join(repoRoot, "package.json"), "utf-8")
);
const sdk = text(
  isRecord(rootPackage) && isRecord(rootPackage.devDependencies)
    ? rootPackage.devDependencies["iii-sdk"]
    : undefined
);
export const minorOf = (version: string): string =>
  version.split(".").slice(0, 2).join(".");

/** Runs iii and returns its stdout; its stderr is shown, or dropped when `quiet`. */
const iii = (args: readonly string[], quiet = false) =>
  execFileSync(bin, ["--no-update-check", ...args], {
    cwd: repoRoot,
    encoding: "utf-8",
    env: cleanEnv,
    stdio: ["ignore", "pipe", quiet ? "ignore" : "inherit"],
  });

const installHint = () =>
  `Install it: curl -fsSL https://iii.dev/registry/install/iii/${sdk}.sh | sh\n` +
  "(or put it anywhere and set III_BIN to its path).";

/** The installed iii's version, whatever it is. */
export const iiiVersion = (): string => {
  try {
    return iii(["--version"])
      .trim()
      .replace(/^iii\s+/u, "");
  } catch {
    throw new Error(
      `iii ${sdk} is not installed (no \`${bin}\` found). ${installHint()}`
    );
  }
};

/** The installed iii's version, when it is the pinned SDK's minor. */
export const pinnedIii = (): string => {
  const version = iiiVersion();
  if (minorOf(version) !== minorOf(sdk)) {
    throw new Error(
      `iii ${version} is installed; this repository pins iii-sdk ${sdk}, which runs against iii ${minorOf(sdk)}.x. ${installHint()}`
    );
  }
  return version;
};

/** `iii call <fn> --no-follow` on the scratch engine, its JSON answer as a record. */
const callJson = (url: string, fn: string, args: readonly string[] = []) => {
  const answer: unknown = JSON.parse(
    iii(["call", fn, "--engine", url, "--no-follow", ...args])
  );
  return isRecord(answer) ? answer : {};
};

/**
 * This worktree's compose project as `iii ps` sees it: its daemon, engine and workers. Empty
 * without a compose file; null when `iii ps` cannot be read, which callers treat as "maybe
 * running", never as "stopped".
 */
export const ours = () => {
  let canonical = "";
  try {
    canonical = realpathSync(composePath);
  } catch {
    return [];
  }
  try {
    return projectProcesses(iii(["ps", "--json"], true), canonical);
  } catch {
    return null;
  }
};

const killAndWait = async (force: boolean, seconds: number) => {
  try {
    // Quiet: with nothing left to stop it says so, which is no news here.
    iii(["kill", "--compose", dir, ...(force ? ["--force"] : [])], true);
  } catch {
    // What is left is read again below.
  }
  const none = await poll(
    () => (ours()?.length === 0 ? true : undefined),
    250,
    Date.now() + seconds * 1000
  );
  return none === true;
};

/**
 * Stops every process of this worktree's compose project with iii's own `iii kill --compose`,
 * which knows them by their compose file, not by a pid that may since belong to something else.
 * Always asks, whatever `iii ps` said before. True once `iii ps` lists none of them.
 */
export const stopProject = async (): Promise<boolean> =>
  (await killAndWait(false, 20)) || (await killAndWait(true, 5));

/** What compose on `url` says of the project: ready, failed, or still waiting. */
export const composeStatus = (url: string) => {
  try {
    return composeState(
      iii(["call", "compose::status", "--engine", url, "--no-follow"], true)
    );
  } catch {
    return "waiting";
  }
};

const ENDED = new Set(["succeeded", "failed", "cancelled"]);

/** compose::add the workers, then wait for its operation to end; compose pins their versions. */
export const addWorkers = async (
  url: string,
  workers: readonly string[]
): Promise<string> => {
  const names = workers.join(", ");
  const operation = text(
    callJson(
      url,
      "compose::add",
      workers.map((worker) => `worker=${worker}`)
    ).operation_id
  );
  const ended = await poll(
    () => {
      const state = callJson(url, "compose::operation", [
        `operation_id=${operation}`,
      ]);
      return ENDED.has(text(state.status)) ? state : undefined;
    },
    1000,
    Date.now() + 300_000
  );
  const detail =
    ended !== undefined && isRecord(ended.last_event)
      ? text(ended.last_event.detail)
      : "";
  if (ended?.status !== "succeeded") {
    throw new Error(
      `Adding ${names} ended ${text(ended?.status) || "unfinished"}: ${detail || `see \`iii call compose::operation operation_id=${operation} --engine ${url}\``}`
    );
  }
  return `Added ${names}: ${detail}.`;
};
