// This worktree's scratch engine: where `pnpm engine` keeps it, the marker it writes, and the check
// `pnpm call` and a worker's `dev` make before they connect. An engine counts as this worktree's
// only when the marker names III_URL's port and the process it names is alive and listening on
// that port on loopback. Anything else is refused, unless III_ALLOW_SHARED_ENGINE=1.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { Option, Schema } from "effect";

import { LinuxIdentity, linuxEngineOf } from "./scratch-linux.ts";

/** iii's default engine port. Reserved: never a scratch engine's, even on loopback. */
export const RESERVED_PORT = 49_134;
/** Ports a scratch engine never takes: iii's default, and the placeholder `.env` files carry. */
export const NEVER_SCRATCH: ReadonlySet<number> = new Set([
  RESERVED_PORT,
  49_999,
]);
export const ALLOW_SHARED = "III_ALLOW_SHARED_ENGINE";

const Port = Schema.Int.check(
  Schema.isBetween({ maximum: 65_535, minimum: 1 })
);
const Pid = Schema.Int.check(
  Schema.isBetween({ maximum: 4_194_304, minimum: 1 })
);

/** What `pnpm engine` writes once its engine is up, and removes when it stops it. */
export const MarkerSchema = Schema.Struct({
  /** The compose daemon that owns the engine and its workers. */
  composePid: Pid,
  httpPort: Port,
  iii: Schema.String,
  linux: Schema.optionalKey(LinuxIdentity),
  /** The engine process, which listens on `port`. */
  pid: Pid,
  port: Port,
  startedAt: Schema.String,
  url: Schema.String,
});
export type Marker = typeof MarkerSchema.Type;

/** The environment the check reads. */
export type Env = Readonly<Partial<Record<string, string>>>;

export const repoRoot = path.resolve(import.meta.dirname, "..");
export const engineDir = (root: string): string =>
  path.join(root, ".iii", "engine");
export const markerPath = (root: string): string =>
  path.join(engineDir(root), "engine.json");

export const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return undefined;
  }
};

/**
 * The processes listening on 127.0.0.1:`port` (only `pid`, when given); a wildcard bind does not
 * count. Throws when `lsof` is not installed, since nothing can be said then.
 */
export const listenersOn = (port: number, pid?: number): number[] => {
  try {
    const out = execFileSync(
      "lsof",
      [
        "-nP",
        ...(pid === undefined ? [] : ["-a", "-p", String(pid)]),
        `-iTCP@127.0.0.1:${port}`,
        "-sTCP:LISTEN",
        "-t",
      ],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }
    );
    return out
      .split("\n")
      .filter((line) => line !== "")
      .map(Number);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(
        "lsof is not installed, and the check needs it to see which process listens on the port",
        { cause: error }
      );
    }
    // lsof exits 1 when nothing matches.
    return [];
  }
};

/** The marker in `root`, or undefined when there is none or it is not one `pnpm engine` wrote. */
export const readMarker = (root: string): Marker | undefined =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(MarkerSchema))(
      readText(markerPath(root)) ?? ""
    )
  );

/**
 * Whether a process is the engine compose started for `composeDir`, from what `ps` says of it:
 * its executable `comm` and its command line on systems without the Linux role label.
 * Compose starts the engine as `<path>/iii --config <composeDir>/<namespace>/…`, with the path
 * of the iii that runs compose (the cached copy is absolute). Both must name a binary called
 * `iii`, and the config must follow that binary directly: a shell or another program that only
 * mentions the path is not the engine.
 */
export const isEngineCommand = (
  comm: string,
  command: string,
  composeDir: string
): boolean => {
  const at = command.indexOf(` --config ${composeDir}${path.sep}`);
  return (
    at > 0 &&
    path.basename(comm.trim()) === "iii" &&
    path.basename(command.slice(0, at)) === "iii"
  );
};

/** What the check asks of the machine; tests give their own. */
export interface Probes {
  readonly alive: (pid: number) => boolean;
  /** Whether `pid` is the iii engine compose started for the worktree at `root`. */
  readonly engineOf: (pid: number, root: string, marker?: Marker) => boolean;
  readonly listening: (pid: number, port: number) => boolean;
}

export const systemProbes: Probes = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: the process exists but belongs to someone else.
      return (
        error instanceof Error && "code" in error && error.code === "EPERM"
      );
    }
  },
  engineOf: (pid, root, supplied) => {
    if (process.platform === "linux") {
      const marker = supplied ?? readMarker(root);
      return marker?.pid === pid && linuxEngineOf(marker, root);
    }
    try {
      const ps = (field: string) =>
        execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      return isEngineCommand(
        ps("comm"),
        ps("command"),
        path.join(realpathSync(engineDir(root)), ".iii", "compose")
      );
    } catch {
      return false;
    }
  },
  listening: (pid, port) => listenersOn(port, pid).includes(pid),
};

const portOf = (url: URL): number => {
  if (url.port !== "") {
    return Number(url.port);
  }
  return url.protocol === "wss:" ? 443 : 80;
};

/** Why the address is not on a scratch engine before any marker is read, or undefined. */
const addressRefusal = (url: string): string | undefined => {
  if (url.trim() === "") {
    return `III_URL is not set, and the SDK would then use port ${RESERVED_PORT}, which is reserved`;
  }
  if (!URL.canParse(url)) {
    return "III_URL is not a ws:// address";
  }
  const parsed = new URL(url);
  if (portOf(parsed) === RESERVED_PORT) {
    return `III_URL is on port ${RESERVED_PORT}, which is reserved: a scratch engine never uses it`;
  }
  // 127.0.0.1 alone: the engine listens there and nowhere else, and `localhost` or [::1] could
  // reach another listener on the same port.
  return parsed.hostname === "127.0.0.1"
    ? undefined
    : "III_URL's host is not 127.0.0.1, where the scratch engine listens";
};

/**
 * Why `url` is not this worktree's scratch engine, or undefined when it is (or when
 * III_ALLOW_SHARED_ENGINE=1). Never repeats the address: it would end up pasted into reports.
 */
export const refusal = (
  url: string | undefined,
  root: string,
  env: Env,
  probes: Probes = systemProbes
): string | undefined => {
  if (env[ALLOW_SHARED] === "1") {
    return undefined;
  }
  const early = addressRefusal(url ?? "");
  if (early !== undefined) {
    return early;
  }
  const port = portOf(new URL(url ?? ""));
  const marker = readMarker(root);
  if (marker === undefined) {
    return `this worktree has no scratch engine (no ${path.relative(root, markerPath(root))})`;
  }
  if (marker.port !== port) {
    return `III_URL is on port ${port}, and this worktree's scratch engine is on port ${marker.port}`;
  }
  const restart =
    process.platform === "linux" && !marker.linux
      ? ". The marker lacks Linux process details. Stop and restart with `pnpm engine stop` and `pnpm engine`"
      : "";
  if (!probes.alive(marker.pid)) {
    return `this worktree's scratch engine (pid ${marker.pid}) is not running${restart}`;
  }
  if (!probes.engineOf(marker.pid, root, marker)) {
    return `process ${marker.pid} is not the iii engine of this worktree's .iii/engine, so it is not its scratch engine${restart}`;
  }
  if (!probes.listening(marker.pid, marker.port)) {
    return `process ${marker.pid} is not listening on 127.0.0.1:${marker.port}, so it is not this worktree's scratch engine`;
  }
  return undefined;
};

/** The whole message a refused command prints. */
export const refusalMessage = (reason: string): string =>
  [
    `Refused: ${reason}.`,
    "Proofs run on this worktree's scratch engine: `pnpm engine` starts one and writes its III_URL into .env.",
    `Only merged, independently read code goes on a shared engine; whoever applies it sets ${ALLOW_SHARED}=1 for that command.`,
  ].join("\n");

/** Whether the worktree's .env sets the override, which is for one command and never kept. */
export const envFileAllows = (root: string): boolean =>
  (readText(path.join(root, ".env")) ?? "")
    .split("\n")
    .some((line) =>
      new RegExp(`^\\s*(?:export\\s+)?${ALLOW_SHARED}\\s*=`, "u").test(line)
    );

/** A note when III_URL comes from the shell, which wins over .env, so `pnpm engine` cannot fix it. */
const shellHint = (root: string, env: Env) => {
  const fromFile = (readText(path.join(root, ".env")) ?? "")
    .split("\n")
    .map(
      (line) =>
        // Quotes around the value are dropped, as node's --env-file drops them.
        /^\s*(?:export\s+)?III_URL\s*=\s*(?<quote>["']?)(?<url>[^\s"']*)\k<quote>/u.exec(
          line
        )?.groups?.url
    )
    .findLast((url) => url !== undefined);
  return env.III_URL !== undefined &&
    fromFile !== undefined &&
    fromFile !== env.III_URL
    ? "\nIII_URL is set in your shell, which wins over .env: unset it there."
    : "";
};

/** Exits when III_URL is not this worktree's scratch engine; says so when the check is waived. */
export const exitUnlessScratch = (
  root: string = repoRoot,
  env: Env = process.env
): void => {
  if (envFileAllows(root)) {
    process.stderr.write(
      `Refused: .env sets ${ALLOW_SHARED}. It is for one command, given on that command's line; remove it from .env.\n`
    );
    process.exit(1);
  }
  if (env[ALLOW_SHARED] === "1") {
    process.stderr.write(
      `${ALLOW_SHARED}=1: III_URL is not checked against this worktree's scratch engine.\n`
    );
    return;
  }
  let reason: string | undefined = "";
  try {
    reason = refusal(env.III_URL, root, env);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  if (reason !== undefined) {
    process.stderr.write(`${refusalMessage(reason)}${shellHint(root, env)}\n`);
    process.exit(1);
  }
};
