// What `pnpm engine` asks the iii binary (engine-binary.ts says which one): its version, the processes of this worktree's compose
// project (`iii ps`), stopping them (`iii kill --compose`), whether they are ready
// (`compose::status`), and adding stock workers (`compose::add`). Failures are thrown as Errors
// whose message says what to do.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { PINNED_III, readReleases, resolveIii } from "./engine-binary.ts";
import { composeState, poll, projectProcesses } from "./engine-process.ts";
import { localEngineEnvironment } from "./engine-start.ts";
import { engineDir, repoRoot } from "./scratch-engine.ts";
import { isRecord, text } from "./worker-shape.ts";

export const dir = engineDir(repoRoot);
export const composePath = path.join(dir, "worker-compose.yaml");
// Compose prefers III_URL over the compose file's engine; it must only ever see its own.
const { III_URL: _ignored, ...withoutUrl } = process.env;
export const cleanEnv = localEngineEnvironment(withoutUrl);

const sdk = PINNED_III;
export const minorOf = (version: string): string =>
  version.split(".").slice(0, 2).join(".");

let bin = "";
let named = false;

/** The binary `prepareIii` chose. */
export const iiiBin = (): string => {
  if (bin === "") {
    throw new Error("prepareIii() runs before iii does.");
  }
  return bin;
};

/**
 * Chooses the binary every later call runs: III_BIN when set, else the verified copy of the
 * pinned release in the user's cache, downloaded first when it is not there. Says so when it
 * downloaded, or undefined.
 */
export const prepareIii = async (): Promise<string | undefined> => {
  const { bin: chosen, from } = await resolveIii(sdk, readReleases(), {
    arch: process.arch,
    env: process.env,
    home: homedir(),
    platform: process.platform,
  });
  bin = chosen;
  named = from === "III_BIN";
  return from === "download"
    ? `Downloaded iii ${sdk} from iii's GitHub releases into ${path.dirname(bin)}; its SHA-256 is the one in scripts/iii-release.json.`
    : undefined;
};

/** Runs iii and returns its stdout; its stderr is shown, or dropped when `quiet`. */
const iii = (args: readonly string[], quiet = false) =>
  execFileSync(iiiBin(), ["--no-update-check", ...args], {
    cwd: repoRoot,
    encoding: "utf-8",
    env: cleanEnv,
    stdio: ["ignore", "pipe", quiet ? "ignore" : "inherit"],
  });

const fixHint = () =>
  named
    ? `Point III_BIN at an iii ${minorOf(sdk)}.x binary, or unset it and \`pnpm engine\` downloads the verified iii ${sdk}.`
    : `Set III_BIN to an iii ${minorOf(sdk)}.x binary that runs here.`;

/** The installed iii's version, whatever it is. */
export const iiiVersion = (): string => {
  try {
    return iii(["--version"])
      .trim()
      .replace(/^iii\s+/u, "");
  } catch {
    throw new Error(
      `\`${bin}\` did not run as iii${named ? " (it is what III_BIN names)" : ""}. ${fixHint()}`
    );
  }
};

/** The installed iii's version, when it is the pinned SDK's minor. */
export const pinnedIii = (): string => {
  const version = iiiVersion();
  if (minorOf(version) !== minorOf(sdk)) {
    throw new Error(
      `\`${bin}\` is iii ${version}; this repository pins iii-sdk ${sdk}, which runs against iii ${minorOf(sdk)}.x. ${fixHint()}`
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

/** Whether a `--with` argument is a compose container written as JSON, not a worker's name. */
const isContainer = (worker: string) => worker.trimStart().startsWith("{");

/**
 * compose::add the workers, then wait for its operation to end; compose pins their versions.
 * Each is a stock worker's name, or a container as JSON, such as
 * `{"worker":"package://database","environment":{…},"config_override":{…}}`.
 */
export const addWorkers = async (
  url: string,
  workers: readonly string[]
): Promise<string> => {
  const names = workers
    .map((worker) =>
      isContainer(worker)
        ? (/"worker"\s*:\s*"(?<name>[^"]+)"/u.exec(worker)?.groups?.name ??
          "a container")
        : worker
    )
    .join(", ");
  const inputs = workers.map((worker) =>
    isContainer(worker) ? worker : JSON.stringify(worker)
  );
  // On a cold start compose::status can answer before the daemon has
  // registered the mutation and its progress reader. Probe registration
  // only. Never retry the mutation after an ambiguous result.
  const registered = () => {
    try {
      return ["compose::add", "compose::operation"].every(
        (id) =>
          callJson(url, "engine::functions::info", [`function_id=${id}`])
            .function_id === id
      );
    } catch {
      return false;
    }
  };
  const ready = await poll(
    () => (registered() ? true : undefined),
    250,
    Date.now() + 15_000
  );
  if (!ready) {
    throw new Error(
      "Compose did not register compose::add and compose::operation within 15 seconds."
    );
  }
  const operation = text(
    callJson(url, "compose::add", [`workers=[${inputs.join(",")}]`])
      .operation_id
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
