// What is known of every repository and of the one machine, in one place. The listeners write what
// GitHub says, the machine's loop what it does; whose turn it is and what a person sees are read
// from it.
import { Context, Effect, Layer, SubscriptionRef } from "effect";

import type { Counts, Queue } from "./actions.ts";
import type { RepositoryStatus } from "./contracts.ts";

export type Status = typeof RepositoryStatus.Type;

/** After a machine that could not start, and the first pause after one that failed. */
export const AGAIN_MS = 30_000;
/**
 * The longest pause after machines that could not start. GitHub answers a question without a login
 * sixty times an hour, and each try for a machine asks one (machine.ts, stillPrivate).
 */
const MOST_LATER_MS = 300_000;
/** How long another repository has to be given a job before the same one goes again. */
const TURN_MS = 5000;

export interface Repository {
  /** The runner of the last job, until GitHub has said that the job is over, or until then. */
  readonly awaiting: { readonly name: string; readonly until: number } | null;
  /** Why nobody listens for its jobs now. */
  readonly failing: string | null;
  /** Why its waiting job has no machine. */
  readonly held: string | null;
  /**
   * Until when a job of its counts as at work in a machine that an earlier start of this worker asked
   * for; 0 when none does. GitHub's numbers end it earlier.
   */
  readonly inheritedUntil: number;
  readonly lastJob: Status["last_job"];
  /** No machine for it before then. */
  readonly notBefore: number;
  /** The runners whose job GitHub has said is over. */
  readonly over: ReadonlySet<string>;
  readonly pause: number;
  /** While somebody listens. */
  readonly queue: Queue | null;
  readonly servedAt: number;
  /** Jobs GitHub has given to it that no runner has taken yet. */
  readonly waiting: number;
}

export interface State {
  /** When the machine was last given back. */
  readonly freeAt: number;
  /** Whose job the machine has. */
  readonly holder: string | null;
  /** No machine for anybody before then. */
  readonly machineFrom: number;
  /** How long the next machine that can't start yet keeps everybody waiting. */
  readonly machinePause: number;
  /** Why the last machine could not start yet; whoever waits meanwhile waits for that. */
  readonly machineWhy: string | null;
  readonly repositories: ReadonlyMap<string, Repository>;
}

const NEW: Repository = {
  awaiting: null,
  failing: null,
  held: null,
  inheritedUntil: 0,
  lastJob: null,
  notBefore: 0,
  over: new Set(),
  pause: AGAIN_MS,
  queue: null,
  servedAt: 0,
  waiting: 0,
};

/** The machine when nothing keeps it from starting. */
export const RESTED = {
  machineFrom: 0,
  machinePause: AGAIN_MS,
  machineWhy: null,
} as const satisfies Partial<State>;

export class Board extends Context.Service<
  Board,
  {
    readonly label: string;
    /** What is missing before anything can run here. */
    readonly problem: string | null;
    readonly state: SubscriptionRef.SubscriptionRef<State>;
  }
>()("github-runner/Board") {}

export const boardOf = (options: {
  readonly label: string;
  readonly problem?: string;
  readonly repositories: readonly string[];
}) =>
  Layer.effect(
    Board,
    SubscriptionRef.make<State>({
      freeAt: 0,
      holder: null,
      ...RESTED,
      repositories: new Map(options.repositories.map((name) => [name, NEW])),
    }).pipe(
      Effect.map((state) => ({
        label: options.label,
        problem: options.problem ?? null,
        state,
      }))
    )
  );

/**
 * What GitHub's numbers change; nothing when it gave none. With nothing waiting, whatever held a job
 * up is over.
 */
export const countsOf = (
  known: Repository,
  counts: Counts | undefined
): Partial<Repository> => {
  if (counts === undefined) {
    return {};
  }
  const { running, waiting } = counts;
  const now = {
    inheritedUntil: running > 0 ? known.inheritedUntil : 0,
    waiting,
  };
  return waiting === 0
    ? { ...now, held: null, notBefore: 0, pause: AGAIN_MS }
    : now;
};

/**
 * Whose job has the machine, one that an earlier start of this worker began among them. That one
 * counts only while somebody listens for its end: let go too early, the program still answers
 * "later" to whoever comes next.
 */
const busyWith = ({ holder, repositories }: State, now: number) =>
  holder ??
  [...repositories].find(
    ([, { inheritedUntil, queue }]) => queue !== null && inheritedUntil > now
  )?.[0] ??
  null;

/**
 * Changes one repository, and with `rest` the machine too, in one step. Once no job waits anywhere,
 * nothing is left of what kept the last machine from starting.
 */
export const change = Effect.fnUntraced(function* change(
  name: string,
  of: (now: Repository) => Partial<Repository>,
  rest: Partial<Omit<State, "repositories">> = {}
) {
  const { state } = yield* Board;
  yield* SubscriptionRef.update(state, (now) => {
    const known = now.repositories.get(name) ?? NEW;
    const repositories = new Map(now.repositories).set(name, {
      ...known,
      ...of(known),
    });
    // What a listener that failed last heard counts for nothing.
    const idle = [...repositories.values()].every(
      ({ queue, waiting }) => queue === null || waiting === 0
    );
    const next = { ...now, ...rest, repositories };
    return idle ? { ...next, ...RESTED } : next;
  });
});

/** After a machine that could not start yet: a pause for everybody, twice as long each time in a row. */
export const restOf = (
  { machinePause }: State,
  now: number,
  machineWhy: string
): Pick<State, "machineFrom" | "machinePause" | "machineWhy"> => ({
  machineFrom: now + machinePause,
  machinePause: Math.min(machinePause * 2, MOST_LATER_MS),
  machineWhy,
});

const isReady = (state: State, now: number) => (repository: Repository) =>
  repository.queue !== null &&
  repository.waiting > 0 &&
  repository.notBefore <= now &&
  // A job that was quick may still count as waiting until GitHub says that it is over.
  (repository.awaiting === null ||
    repository.over.has(repository.awaiting.name) ||
    repository.awaiting.until <= now) &&
  state.machineFrom <= now;

/** Whose job the free machine runs next: whoever has waited longest since its last one. */
export const turnOf = (state: State, now: number): string | null => {
  if (busyWith(state, now) !== null) {
    return null;
  }
  const all = [...state.repositories];
  const latest = Math.max(...all.map(([, { servedAt }]) => servedAt));
  const [next] = all
    .filter(([, repository]) => isReady(state, now)(repository))
    .toSorted(([, one], [, other]) => one.servedAt - other.servedAt);
  if (next === undefined) {
    return null;
  }
  const [name, { servedAt }] = next;
  // GitHub gave the others nothing while the machine was busy: they get a moment to be given a job.
  const again = servedAt === latest && servedAt > 0 && all.length > 1;
  return again && now - state.freeAt < TURN_MS ? null : name;
};

/** How many jobs GitHub may give the repository now. */
export const roomFor = (
  state: State,
  name: string,
  { now, takeJobs }: { readonly now: number; readonly takeJobs: boolean }
) => {
  const busy = busyWith(state, now);
  return takeJobs && (busy === null || busy === name) ? 1 : 0;
};

const stateOf = (
  { failing, held, queue, waiting }: Repository,
  running: boolean,
  takeJobs: boolean,
  machineWhy: string | null
): Pick<Status, "state" | "why"> => {
  if (running) {
    return { state: "running", why: null };
  }
  if (failing !== null) {
    return { state: "failing", why: failing };
  }
  if (queue === null) {
    return { state: "starting", why: null };
  }
  if (!takeJobs) {
    return { state: "paused", why: null };
  }
  const why = held ?? machineWhy;
  return why !== null && waiting > 0
    ? { state: "held", why }
    : { state: "waiting", why: null };
};

/** What a person sees. */
export const shown = (
  state: State,
  takeJobs: boolean,
  now: number
): readonly Status[] => {
  const busy = busyWith(state, now);
  // While a job runs, the others wait for its end.
  const machineWhy = busy === null ? state.machineWhy : null;
  return [...state.repositories].map(([name, repository]) => ({
    last_job: repository.lastJob,
    repository: name,
    ...stateOf(repository, busy === name, takeJobs, machineWhy),
  }));
};

/** The repository's name without its owner, which is somebody's account. */
export const shortOf = (name: string) => name.slice(name.indexOf("/") + 1);
