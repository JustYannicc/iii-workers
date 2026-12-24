// A heavy run's share of the machine's cores while it holds a slot (scripts/heavy-slot.ts sets
// III_RUN_CORES), so a full pool does not mean every run on every core. The tools read it here;
// where it is unset (CI, or a tool run by hand) they keep their own defaults.

export const RUN_CORES = "III_RUN_CORES";
/** Vitest's own: its workers, the run's share, and in `pnpm -r … test` each package's part of it. */
export const VITEST_WORKERS = "VITEST_MAX_WORKERS";

const positive = (value: string | undefined): number | undefined => {
  const count = Number(value);
  return Number.isInteger(count) && count > 0 ? count : undefined;
};

/** One run's share: the cores divided among the slots, at least 1. */
export const shareOf = (cores: number, slots: number): number =>
  Math.max(1, Math.floor(cores / slots));

/** This run's share of the cores, or undefined when uncapped. */
export const runCores = (env = process.env): number | undefined =>
  positive(env[RUN_CORES]);

/**
 * `pnpm -r test` under a share of `cores`: about half as many packages at once, each Vitest with
 * the rest, so packages times workers stays within the share.
 */
export const testSplit = (cores: number) => {
  const packages = Math.max(1, Math.floor(cores / 2));
  return { packages, workers: Math.max(1, Math.floor(cores / packages)) };
};

/**
 * scripts/typecheck.ts under a share of `cores`: every checker runs on one thread (GOMAXPROCS for
 * tsc, a Go program; RAYON_NUM_THREADS for tsrs), so with `checkers` side by side on each project,
 * the share divided by them.
 */
export const typecheckProjects = (cores: number, checkers: number): number =>
  Math.max(1, Math.floor(cores / checkers));

export const ONE_THREAD = { GOMAXPROCS: "1", RAYON_NUM_THREADS: "1" };
