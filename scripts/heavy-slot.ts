// The repository's heavy runs (the whole-repo lint, type check, tests, check:worker and the template
// proof) take a slot from one small pool shared by every worktree on this machine,
// so many worktrees working at once queue instead of starving the machine. The package.json entry
// of each heavy script calls this with the script that does the work:
//   node scripts/heavy-slot.ts <script> [args…]    runs `pnpm run <script> [args…]` once a slot is free
// III_HEAVY_SLOTS sets the pool's size (default 3). What a run starts runs inside its slot, and a
// run in a heavy slot gets III_RUN_CORES, its share of the cores (scripts/run-cores.ts), which the
// tools it starts keep to. On CI, where each job has a machine of its own, there is no pool and
// no cap.
//   node scripts/heavy-slot.ts --pool land <script> [args…]
// takes the one slot of the land pool instead: landings go one at a time, and one waiting on CI
// holds no heavy slot, while the gates it runs take a heavy slot each like any other run.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Option, Schema } from "effect";

import { RUN_CORES, shareOf, VITEST_WORKERS } from "./run-cores.ts";

const DEFAULT_SLOTS = 3;
const DEFAULT_MIN_FREE_GB = 10;
const BYTES_PER_GB = 1_000_000_000;
const POLL_MS = 2000;
// A slot taken by a process that died before it wrote its owner, after this long, is free again.
const UNOWNED_GRACE_MS = 30_000;

export interface HostVolumeSpace {
  readonly label: string;
  readonly path: string;
  readonly freeBytes: number;
}

interface MinimumFreeGB {
  readonly gb: number;
  readonly malformed: boolean;
}

interface HostDiskCheck {
  readonly refusal: string | undefined;
  readonly spaces: HostVolumeSpace[];
}

interface StatfsSpace {
  readonly bavail: number;
  readonly bsize: number;
}

type StatfsProbe = (path: string) => StatfsSpace;

export const minimumFreeGB = (
  value = process.env.III_HEAVY_MIN_FREE_GB
): MinimumFreeGB => {
  if (value === undefined) {
    return { gb: DEFAULT_MIN_FREE_GB, malformed: false };
  }
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  if (
    /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(trimmed) &&
    Number.isFinite(parsed) &&
    (parsed > 0 || trimmed === "0")
  ) {
    return { gb: parsed, malformed: false };
  }
  return { gb: DEFAULT_MIN_FREE_GB, malformed: true };
};

const freeSpaceOn = (
  checkout: string,
  temporary: string,
  statfs: StatfsProbe = statfsSync
): HostVolumeSpace[] => {
  const byDevice = new Map<number, HostVolumeSpace>();
  const candidates = [
    { label: "checkout", path: checkout },
    { label: "OS temp directory", path: temporary },
  ];
  for (const candidate of candidates) {
    const device = statSync(candidate.path).dev;
    const existing = byDevice.get(device);
    if (existing !== undefined) {
      byDevice.set(device, {
        ...existing,
        label: `${existing.label} and ${candidate.label}`,
      });
      continue;
    }
    const stats = statfs(candidate.path);
    byDevice.set(device, {
      freeBytes: stats.bavail * stats.bsize,
      label: candidate.label,
      path: candidate.path,
    });
  }
  return [...byDevice.values()];
};

export const hostFreeSpace = (
  options: {
    readonly checkout?: string;
    readonly temporary?: string;
    readonly statfs?: StatfsProbe;
  } = {}
): HostVolumeSpace[] =>
  freeSpaceOn(
    options.checkout ?? process.cwd(),
    options.temporary ?? tmpdir(),
    options.statfs
  );

const formatGB = (bytes: number): string => {
  const gb = Math.floor((bytes / BYTES_PER_GB) * 100) / 100;
  return `${gb.toFixed(2).replace(/\.?0+$/u, "")} GB`;
};

export const checkHostDisk = (
  script: string,
  minimumGB: number,
  options: {
    readonly checkout?: string;
    readonly temporary?: string;
    readonly statfs?: StatfsProbe;
  } = {}
): HostDiskCheck => {
  let spaces: HostVolumeSpace[];
  try {
    spaces = hostFreeSpace(options);
  } catch (error) {
    return {
      refusal: `${script}: refusing heavy slot because free space could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      spaces: [],
    };
  }
  const minimumBytes = minimumGB * BYTES_PER_GB;
  const belowFloor = spaces.filter((space) => space.freeBytes < minimumBytes);
  return {
    refusal:
      belowFloor.length === 0
        ? undefined
        : `${script}: refusing heavy slot: ${belowFloor
            .map(
              (space) =>
                `${formatGB(space.freeBytes)} free on ${space.label} volume (${space.path})`
            )
            .join("; ")}; ${formatGB(minimumBytes)} minimum`,
    spaces,
  };
};

export const waitingLine = (
  script: string,
  aheadCount: number,
  slots: number,
  spaces: readonly HostVolumeSpace[]
): string =>
  `${script}: waiting for a slot (${aheadCount} ahead, ${slots} slots on this machine; ${
    spaces.length === 0
      ? "host free space unavailable"
      : spaces
          .map(
            (space) =>
              `${formatGB(space.freeBytes)} free on ${space.label} volume (${space.path})`
          )
          .join("; ")
  })`;

export const slotCount = (value = process.env.III_HEAVY_SLOTS): number => {
  const count = Number(value);
  return Number.isInteger(count) && count > 0 ? count : DEFAULT_SLOTS;
};

export interface Pool {
  /** Its folder under the cache folder. */
  readonly folder: string;
  /** Set for everything a run starts, so the same pool inside it takes no second slot. */
  readonly held: string;
  readonly slots: () => number;
}

export const POOLS = {
  heavy: { folder: "heavy-slots", held: "III_HEAVY_SLOT", slots: slotCount },
  land: { folder: "land-slot", held: "III_LAND_SLOT", slots: () => 1 },
} as const satisfies Record<string, Pool>;

const byName: ReadonlyMap<string, Pool> = new Map(Object.entries(POOLS));

export const poolDir = (pool: Pool = POOLS.heavy, home = homedir()) =>
  path.join(
    process.env.XDG_CACHE_HOME ?? path.join(home, ".cache"),
    "iii-workers",
    pool.folder
  );

/** Whether a process is still running. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const decodeOwner = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Int }))
);

const pidIn = (file: string): number | undefined => {
  try {
    return Option.getOrUndefined(
      Option.map(decodeOwner(readFileSync(file, "utf-8")), (owner) => owner.pid)
    );
  } catch {
    return undefined;
  }
};

/** Frees a slot whose owner has died, or that nobody claimed in time. */
export const reclaim = (slot: string, now = Date.now()): void => {
  const pid = pidIn(path.join(slot, "owner.json"));
  if (pid === undefined) {
    const made = statSync(slot, { throwIfNoEntry: false })?.mtimeMs ?? now;
    if (now - made > UNOWNED_GRACE_MS) {
      rmSync(slot, { force: true, recursive: true });
    }
    return;
  }
  if (!alive(pid)) {
    rmSync(slot, { force: true, recursive: true });
  }
};

/** Takes a free slot and returns its folder, or undefined when all are taken. */
export const take = (
  pool: string,
  slots: number,
  owner: { readonly pid: number; readonly script: string; readonly cwd: string }
): string | undefined => {
  for (let index = 0; index < slots; index += 1) {
    const slot = path.join(pool, `slot-${index}`);
    reclaim(slot);
    try {
      mkdirSync(slot);
    } catch {
      continue;
    }
    writeFileSync(
      path.join(slot, "owner.json"),
      JSON.stringify({ ...owner, started: new Date().toISOString() })
    );
    return slot;
  }
  return undefined;
};

/** The live runs that started waiting before `me`; dead waiters are cleared on the way. */
export const ahead = (queue: string, me: string): number =>
  readdirSync(queue)
    .filter((name) => name < me)
    .filter((name) => {
      const pid = Number(name.split("-")[1]);
      if (Number.isInteger(pid) && alive(pid)) {
        return true;
      }
      rmSync(path.join(queue, name), { force: true });
      return false;
    }).length;

const runIt = async (
  script: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<number> => {
  const child = spawn("pnpm", ["run", "--silent", script, ...args], {
    env,
    stdio: "inherit",
  });
  const forward = (signal: NodeJS.Signals) => () => {
    child.kill(signal);
  };
  process.on("SIGINT", forward("SIGINT"));
  process.on("SIGTERM", forward("SIGTERM"));
  await once(child, "close");
  return child.exitCode ?? (child.signalCode === null ? 1 : 128);
};

/** Waits for this run's turn and a free slot, saying how many runs are ahead when that changes. */
const waitForSlot = async (
  wait: {
    readonly queue: string;
    readonly me: string;
    readonly pool: string;
    readonly slots: number;
    readonly script: string;
    readonly checkDisk: () => HostDiskCheck;
  },
  said = ""
): Promise<string> => {
  const disk = wait.checkDisk();
  if (disk.refusal !== undefined) {
    throw new Error(disk.refusal);
  }
  const before = ahead(wait.queue, wait.me);
  const slot =
    before === 0
      ? take(wait.pool, wait.slots, {
          cwd: process.cwd(),
          pid: process.pid,
          script: wait.script,
        })
      : undefined;
  if (slot !== undefined) {
    return slot;
  }
  const status = waitingLine(wait.script, before, wait.slots, disk.spaces);
  if (status !== said) {
    console.error(status);
  }
  await sleep(POLL_MS);
  return await waitForSlot(wait, status);
};

/** The pool an invocation names (`--pool <name>` first, else heavy) and what follows it. */
export const parseArgs = (
  argv: readonly string[]
):
  | {
      readonly pool: Pool;
      readonly script: string;
      readonly args: readonly string[];
    }
  | undefined => {
  const [first, second, ...rest] = argv;
  if (first === "--pool") {
    const pool = second === undefined ? undefined : byName.get(second);
    const [script, ...args] = rest;
    return pool === undefined || script === undefined
      ? undefined
      : { args, pool, script };
  }
  return first === undefined
    ? undefined
    : {
        args: second === undefined ? rest : [second, ...rest],
        pool: POOLS.heavy,
        script: first,
      };
};

const main = async (argv: readonly string[]): Promise<number> => {
  const parsed = parseArgs(argv);
  if (parsed === undefined) {
    console.error(
      `Usage: node scripts/heavy-slot.ts [--pool ${Object.keys(POOLS).join("|")}] <package.json script> [args…]`
    );
    return 2;
  }
  const { args, script } = parsed;
  if (
    process.env[parsed.pool.held] !== undefined ||
    process.env.CI !== undefined
  ) {
    return await runIt(script, args, process.env);
  }
  const { gb: minimumGB, malformed } = minimumFreeGB();
  if (parsed.pool === POOLS.heavy) {
    if (malformed) {
      console.error(
        `${script}: invalid III_HEAVY_MIN_FREE_GB=${JSON.stringify(process.env.III_HEAVY_MIN_FREE_GB)}; using the ${DEFAULT_MIN_FREE_GB} GB default`
      );
    }
    const disk = checkHostDisk(script, minimumGB);
    if (disk.refusal !== undefined) {
      console.error(disk.refusal);
      return 1;
    }
  }
  const pool = poolDir(parsed.pool);
  const queue = path.join(pool, "waiting");
  mkdirSync(queue, { recursive: true });
  const me = `${process.hrtime.bigint().toString().padStart(20, "0")}-${process.pid}`;
  const ticket = path.join(queue, me);
  writeFileSync(ticket, script);
  let taken: string;
  try {
    taken = await waitForSlot({
      checkDisk: () => {
        if (parsed.pool === POOLS.heavy) {
          return checkHostDisk(script, minimumGB);
        }
        try {
          return { refusal: undefined, spaces: hostFreeSpace() };
        } catch {
          return { refusal: undefined, spaces: [] };
        }
      },
      me,
      pool,
      queue,
      script,
      slots: parsed.pool.slots(),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    rmSync(ticket, { force: true });
  }
  const free = () => {
    rmSync(taken, { force: true, recursive: true });
  };
  process.on("exit", free);
  const env: NodeJS.ProcessEnv = { ...process.env, [parsed.pool.held]: taken };
  // A heavy run keeps to its share of the cores; the land pool's one run only waits and starts
  // gates, which take heavy slots of their own.
  if (parsed.pool === POOLS.heavy) {
    const share = String(shareOf(availableParallelism(), slotCount()));
    env[RUN_CORES] = share;
    env[VITEST_WORKERS] = share;
  }
  try {
    return await runIt(script, args, env);
  } finally {
    free();
  }
};

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
