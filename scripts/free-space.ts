// Heavy runs (scripts/heavy-slot.ts) and, on a Mac, installs (.pnpmfile.mjs) do not start with too
// little free space: a full disk loses what every worktree on it is writing, not only the run that
// filled it. Below III_HEAVY_MIN_FREE_GB (unless set, 20 on a Mac and 10 elsewhere) they refuse, say
// how much is missing and name what frees space without losing anything. Nothing is deleted here, a
// run that has started is never stopped, and what it starts in turn (an install inside a heavy run)
// is not checked again. Free space that cannot be read warns and lets the run start. CI is never
// checked. Node's own modules only: an install reads this before any package is there.
import { statfsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const MAC_MIN_FREE_GB = 20;
const OTHER_MIN_FREE_GB = 10;
const BYTES_PER_GB = 1_000_000_000;
const HUNDREDTHS = 100;

/** Set for everything a heavy run starts. */
export const HEAVY_HELD = "III_HEAVY_SLOT";

export interface HostVolumeSpace {
  readonly label: string;
  readonly path: string;
  readonly freeBytes: number;
}

interface MinimumFreeGB {
  readonly gb: number;
  readonly malformed: boolean;
}

interface FreeSpace {
  /** Why the run may not start, or undefined when it may. */
  readonly refusal: string | undefined;
  readonly spaces: readonly HostVolumeSpace[];
  /** What could not be read, one line each. */
  readonly warnings: readonly string[];
}

interface FreeSpaceOptions {
  readonly checkout?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly statfs?: (path: string) => {
    readonly bavail: number;
    readonly bsize: number;
  };
  readonly temporary?: string;
}

export const minimumFreeGB = (
  value: string | undefined,
  platform: NodeJS.Platform
): MinimumFreeGB => {
  const unset = platform === "darwin" ? MAC_MIN_FREE_GB : OTHER_MIN_FREE_GB;
  if (value === undefined) {
    return { gb: unset, malformed: false };
  }
  const trimmed = value.trim();
  const parsed = Number(trimmed);
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(trimmed) && Number.isFinite(parsed)
    ? { gb: parsed, malformed: false }
    : { gb: unset, malformed: true };
};

const inGB = (hundredths: number): string =>
  `${(hundredths / HUNDREDTHS).toFixed(2).replace(/\.?0+$/u, "")} GB`;

/** Rounded down, so what is just under the limit never reads as the limit. */
export const formatGB = (bytes: number): string =>
  inGB(Math.floor((bytes / BYTES_PER_GB) * HUNDREDTHS));

/** Rounded up, so freeing what is said to be missing is enough. */
const formatMissing = (bytes: number): string =>
  inGB(Math.ceil((bytes / BYTES_PER_GB) * HUNDREDTHS));

const quoted = (value: string): string =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

/** What a person may run to get space back; each brings back or keeps everything it touches. */
const waysToFreeSpace = (root: string): string =>
  [
    "Nothing was deleted. These free space and lose nothing; run them in worktrees of your own:",
    `  find ${quoted(path.join(root, "workers"))} -mindepth 2 -maxdepth 2 -type d -name build -exec rm -rf {} +`,
    "      this worktree's packed workers; pnpm pack-worker builds them again",
    `  pnpm -C ${quoted(root)} clean`,
    "      this worktree's installed packages; pnpm install brings them back",
    "  kiri storage reclaim",
    "      space the container VM no longer uses, where Kiri runs your containers",
  ].join("\n");

const readVolumes = (
  options: FreeSpaceOptions
): Pick<FreeSpace, "spaces" | "warnings"> => {
  const statfs = options.statfs ?? statfsSync;
  const byDevice = new Map<number, HostVolumeSpace>();
  const warnings: string[] = [];
  for (const candidate of [
    { label: "checkout", path: options.checkout ?? process.cwd() },
    { label: "OS temp directory", path: options.temporary ?? tmpdir() },
  ]) {
    try {
      const device = statSync(candidate.path).dev;
      const existing = byDevice.get(device);
      if (existing === undefined) {
        const stats = statfs(candidate.path);
        const freeBytes = stats.bavail * stats.bsize;
        if (!Number.isFinite(freeBytes) || freeBytes < 0) {
          throw new Error("the system gave no usable number");
        }
        byDevice.set(device, { ...candidate, freeBytes });
      } else {
        byDevice.set(device, {
          ...existing,
          label: `${existing.label} and ${candidate.label}`,
        });
      }
    } catch (error) {
      warnings.push(
        `free space on the ${candidate.label} volume (${candidate.path}) could not be read, so it is not checked: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  return { spaces: [...byDevice.values()], warnings };
};

/** Whether `run` may start, by the free space on the volumes it writes to. */
export const checkFreeSpace = (
  run: string,
  options: FreeSpaceOptions = {}
): FreeSpace => {
  const env = options.env ?? process.env;
  if (env.CI !== undefined || env[HEAVY_HELD] !== undefined) {
    return { refusal: undefined, spaces: [], warnings: [] };
  }
  const { spaces, warnings } = readVolumes(options);
  const { gb, malformed } = minimumFreeGB(
    env.III_HEAVY_MIN_FREE_GB,
    options.platform ?? process.platform
  );
  const said = warnings.map((warning) => `${run}: ${warning}`);
  if (malformed) {
    said.unshift(
      `${run}: III_HEAVY_MIN_FREE_GB=${JSON.stringify(env.III_HEAVY_MIN_FREE_GB)} is not a number of GB; using ${gb}`
    );
  }
  const minimum = gb * BYTES_PER_GB;
  const short = spaces
    .filter((space) => space.freeBytes < minimum)
    .map(
      (space) =>
        `${formatMissing(minimum - space.freeBytes)} missing on the ${space.label} volume (${space.path}): ${formatGB(space.freeBytes)} free, ${formatGB(minimum)} needed`
    );
  return {
    refusal:
      short.length === 0
        ? undefined
        : `${run}: not started, too little free space. ${short.join("; ")}.\n${waysToFreeSpace(path.resolve(import.meta.dirname, ".."))}`,
    spaces,
    warnings: said,
  };
};

/** Stops an install on a Mac that is short of space, by throwing, once it has said why. */
export const requireInstallSpace = (
  run: string,
  options: FreeSpaceOptions = {}
): void => {
  if ((options.platform ?? process.platform) !== "darwin") {
    return;
  }
  const { refusal, warnings } = checkFreeSpace(run, options);
  for (const warning of warnings) {
    console.error(warning);
  }
  if (refusal !== undefined) {
    console.error(refusal);
    throw new Error(`${run}: too little free space`);
  }
};
