const INSIDE_GUARD = "/tmp/guard";
// The tools see the same socket in a job volume or a read-only folder of the host.
export const SHARED = "/run/guard";
export const SOCKET = `${SHARED}/proxy.sock`;
// Outside the folder copied in, so no file that came with it can say a program listens.
const GUARD_READY = "/tmp/guard-ready";
const FORWARD_READY = "/tmp/forward-ready";

/**
 * How long each step of a job's start may take, in seconds: each `run`, and each copy, start or
 * wait of the guard and of the forwarder. The guard's container outlives the tools' by what these
 * add up to and a minute and a half more (guardRunArgv).
 */
export const START_SECONDS = { run: 120, step: 30 } as const;

/** What starts a job's two containers. */
export interface RunPlan {
  /** The tools' container; the guard's is `<name>-guard`. */
  readonly name: string;
  readonly image: string;
  readonly memoryGb: number;
  readonly cpus: number;
  /** After this long the tools' container ends by itself; the guard's a little later. */
  readonly seconds: number;
  /** Validated arguments for the guard's network. */
  readonly guardNetwork: readonly string[];
  /** A guard already listening on the host, instead of a container of the job's own. */
  readonly guardSocketDir?: string | undefined;
}

export const guardName = (name: string) => `${name}-guard`;

// What both containers are started with: the image is built on this host (a missing one fails
// here, never pulled under that name), no privilege, the worker's own proxy settings left out,
// and a time after which the container ends by itself and is removed, so a worker that dies
// leaves nothing running for long.
const common = (
  worker: string,
  name: string,
  role: string,
  seconds: number
) => [
  "run",
  "--detach",
  "--pull=never",
  "--rm",
  "--init",
  "--name",
  name,
  "--label",
  `signalbox.${worker}=${role}`,
  "--cap-drop",
  "all",
  "--security-opt",
  "no-new-privileges",
  "--http-proxy=false",
  "--timeout",
  String(seconds),
];

// The tools' container ends by itself this long after the job's time, counted from its own start.
const TOOLS_GRACE = 60;
// The tools' container starts at most this long after the guard's: the guard's `run`, then its
// copy, start and wait.
const TOOLS_START_LATEST = START_SECONDS.run + 3 * START_SECONDS.step;
/** How long after the tools' container the guard's ends by itself, at the least. */
export const GUARD_OUTLIVES = 90;

/**
 * The guard's container: Node and the proxy alone, small limits, the allowed network,
 * and an anonymous volume for its socket, which `--rm` and `rm --volumes` remove with it. It
 * outlives the tools' container, so the volume is free when it goes: the tools' starts at most
 * TOOLS_START_LATEST after it and ends TOOLS_GRACE after the job's time counted from its own
 * start, and the guard's ends GUARD_OUTLIVES after that.
 */
const guardRunArgv = (worker: string, plan: RunPlan): string[] => [
  ...common(
    worker,
    guardName(plan.name),
    "guard",
    plan.seconds + TOOLS_GRACE + TOOLS_START_LATEST + GUARD_OUTLIVES
  ),
  "--memory",
  "256m",
  "--pids-limit",
  "64",
  "--volume",
  SHARED,
  ...plan.guardNetwork,
  plan.image,
  "sleep",
  "infinity",
];

// Mount the folder so a new socket at the same path is visible after a guard restart.
const guardMount = (plan: RunPlan) =>
  plan.guardSocketDir === undefined
    ? ["--volumes-from", guardName(plan.name)]
    : ["--volume", `${plan.guardSocketDir}:${SHARED}:ro`];

/** Stored files are copied in and get no guard mount. */
const runArgv = (worker: string, plan: RunPlan, guarded = true): string[] => [
  ...common(worker, plan.name, "job", plan.seconds + TOOLS_GRACE),
  "--network=none",
  ...(guarded ? guardMount(plan) : []),
  "--memory",
  `${plan.memoryGb}g`,
  "--cpus",
  String(plan.cpus),
  "--pids-limit",
  "512",
  plan.image,
  "sleep",
  "infinity",
];

/**
 * Removes a container, and with it the anonymous volume it made. One that is not there is no
 * failure (`--ignore`), so a removal that fails says something is left.
 */
export const removeArgv = (name: string) => [
  "rm",
  "--force",
  "--ignore",
  "--volumes",
  "--time",
  "0",
  name,
];

/**
 * `podman exec`'s arguments for one program, with the forwarder in its environment. The time limit
 * is enforced inside the container: ending `podman exec` out here would leave it running in there.
 */
const execArgv = (
  proxyEnv: readonly string[],
  name: string,
  program: string,
  args: readonly string[],
  seconds: number
): string[] => [
  "exec",
  ...proxyEnv,
  name,
  "timeout",
  "--signal=KILL",
  String(seconds),
  program,
  ...args,
];

// A hundred looks a tenth of a second apart: each listens in well under one.
const waitFor = (name: string, ready: string) => [
  "exec",
  name,
  "sh",
  "-c",
  `i=0; until [ -e ${ready} ]; do i=$((i+1)); [ "$i" -gt 100 ] && exit 1; sleep 0.1; done`,
];

/** The steps that start the guard in its container: copy it in, start it on the socket, wait. */
const guardArgv = (directory: string, name: string, allowPrivate: boolean) => ({
  copy: ["cp", directory, `${guardName(name)}:${INSIDE_GUARD}`],
  start: [
    "exec",
    "--detach",
    guardName(name),
    "node",
    `${INSIDE_GUARD}/serve.ts`,
    "--socket",
    SOCKET,
    "--ready",
    GUARD_READY,
    ...(allowPrivate ? ["--allow-private"] : []),
  ],
  wait: waitFor(guardName(name), GUARD_READY),
});

/** The steps that start the forwarder in the tools' container, after the guard listens. */
const forwardArgv = (directory: string, name: string) => ({
  copy: ["cp", directory, `${name}:${INSIDE_GUARD}`],
  start: [
    "exec",
    "--detach",
    name,
    "node",
    `${INSIDE_GUARD}/serve.ts`,
    "--forward",
    SOCKET,
    "--ready",
    FORWARD_READY,
  ],
  wait: waitFor(name, FORWARD_READY),
});

/**
 * Whether the way out still answers, asked after a tool fails: any HTTP answer from the guard
 * through the forwarder, within a few seconds (container/guard/probe.ts).
 */
export const probeArgv = (name: string) => [
  "exec",
  name,
  "timeout",
  "--signal=KILL",
  "10",
  "node",
  `${INSIDE_GUARD}/probe.ts`,
];

export interface GuardFiles {
  readonly directory: string;
  readonly proxyUrl: string;
}

/** Pure argument builders, usable without a worker process or installed dependencies. */
export const commands = (worker: string, guard: GuardFiles) => {
  const proxyEnv = [
    ...[
      "http_proxy",
      "https_proxy",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
    ].map((variable) => `${variable}=${guard.proxyUrl}`),
    "no_proxy=",
    "NO_PROXY=",
  ].flatMap((assignment) => ["--env", assignment]);

  return {
    execArgv: execArgv.bind(null, proxyEnv),
    forwardArgv: forwardArgv.bind(null, guard.directory),
    guardArgv: guardArgv.bind(null, guard.directory),
    guardRunArgv: guardRunArgv.bind(null, worker),
    runArgv: runArgv.bind(null, worker),
  };
};
