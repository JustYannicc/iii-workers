// One listener per repository, and one virtual machine for all of them: a job starts when GitHub
// has given one to a repository and the machine is free.
import { randomBytes } from "node:crypto";

import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import {
  implement,
  isObserved,
  raise,
  sayingChanges,
  sayOnChange,
} from "iii-effect";

import { openQueue } from "./actions.ts";
import type { JobEvent, Queue } from "./actions.ts";
import { jobFinished, status, statusChanged } from "./contracts.ts";
import type { RepositoryStatus } from "./contracts.ts";
import { NoRegistration } from "./registration.ts";
import { settings } from "./settings.ts";
import { Machines } from "./vm.ts";

type Status = typeof RepositoryStatus.Type;

/** After a machine that could not start or ran nothing, before the next try. */
const AGAIN = "30 seconds";
/** A listener that failed begins again after this long, then twice as long each time, up to the most. */
const FIRST_PAUSE_MS = 30_000;
const MOST_PAUSE_MS = 600_000;
/** One that listened this long was well: the next failure is a new one. */
const WELL_MS = 300_000;
/** How long GitHub may take to say that a job is over once its machine is gone. */
const WORD_WITHIN = "2 minutes";

export interface JobsOptions {
  /** GitHub's API; a stand-in's in tests. */
  readonly api: string;
  readonly label: string;
  readonly repositories: readonly string[];
}

export class Board extends Context.Service<
  Board,
  {
    readonly label: string;
    readonly rows: SubscriptionRef.SubscriptionRef<ReadonlyMap<string, Status>>;
  }
>()("github-runner/Board") {}

export const boardOf = ({ label, repositories }: JobsOptions) =>
  Layer.effect(
    Board,
    SubscriptionRef.make<ReadonlyMap<string, Status>>(
      new Map(
        repositories.map((repository) => [
          repository,
          { last_job: null, repository, state: "starting", why: null },
        ])
      )
    ).pipe(Effect.map((rows) => ({ label, rows })))
  );

/** The repository's name without its owner, which is somebody's account. */
const shortOf = (repository: string) =>
  repository.slice(repository.indexOf("/") + 1);

const show = Effect.fnUntraced(function* show(
  repository: string,
  change: Partial<Status>
) {
  const { rows } = yield* Board;
  yield* SubscriptionRef.update(rows, (now) => {
    const row = now.get(repository);
    return row === undefined
      ? now
      : new Map(now).set(repository, { ...row, ...change });
  });
});

interface Known {
  /** Jobs GitHub has given to this repository's runners that none has taken yet. */
  readonly waiting: number;
  /** The runners whose job GitHub has said is over. */
  readonly over: ReadonlySet<string>;
}

const tell = Effect.fnUntraced(function* tell(
  repository: string,
  event: JobEvent
) {
  const finished = {
    job: event.jobDisplayName ?? "",
    result: event.result ?? "unknown",
    run_id: event.workflowRunId ?? 0,
  };
  const at = new Date(yield* Clock.currentTimeMillis).toISOString();
  yield* show(repository, { last_job: { ...finished, finished_at: at } });
  if (yield* isObserved(jobFinished)) {
    yield* raise(jobFinished, {
      event_id: event.jobId ?? `${finished.run_id}/${finished.job}`,
      repository: shortOf(repository),
      result: finished.result,
      run_id: finished.run_id,
    }).pipe(
      sayingChanges("telling that a job is over"),
      // The job stands whether or not anybody could be told.
      Effect.ignore
    );
  }
});

/** Runs one job of the repository, once the machine is free. Answers its runner's name when one ran. */
const oneJob = Effect.fnUntraced(function* oneJob(
  repository: string,
  queue: Queue
) {
  const machines = yield* Machines;
  if (yield* queue.isPublic) {
    return yield* new NoRegistration({ reason: "not-private" });
  }
  const name = `iii-${randomBytes(6).toString("hex")}`;
  const { jit, runner } = yield* queue.oneJob(name);
  yield* show(repository, { state: "running", why: null });
  const ended = yield* machines.run(repository, jit).pipe(
    // Whatever happened, nothing stays registered that no machine will use.
    Effect.ensuring(
      queue
        .remove(runner)
        .pipe(sayingChanges("removing a used runner"), Effect.ignore)
    )
  );
  return ended === "ran" ? Option.some(name) : Option.none<string>();
});

/** The one virtual machine, and which repository has it. */
interface Machine {
  readonly free: Semaphore.Semaphore;
  readonly holder: SubscriptionRef.SubscriptionRef<string | undefined>;
}

/** Listens for one repository's jobs and runs them, until something fails. */
const served = Effect.fnUntraced(function* served(
  options: JobsOptions,
  repository: string,
  machine: Machine
) {
  const queue = yield* openQueue({
    api: options.api,
    label: options.label,
    owner: "iii-github-runner",
    repository,
  });
  const known = yield* SubscriptionRef.make<Known>({
    over: new Set(),
    waiting: queue.waiting,
  });
  const idle = Effect.gen(function* idle() {
    const { take_jobs } = yield* settings.get;
    yield* show(repository, {
      state: take_jobs ? "waiting" : "paused",
      why: null,
    });
  });
  yield* idle;
  yield* sayOnChange(`listening for ${repository}'s jobs`, undefined);

  // None while another repository has the machine: GitHub then keeps the job in its own queue.
  const room = Effect.gen(function* room() {
    const holder = yield* SubscriptionRef.get(machine.holder);
    const { take_jobs } = yield* settings.get;
    return take_jobs && (holder === undefined || holder === repository) ? 1 : 0;
  });
  const listen = Effect.gen(function* listen() {
    const capacity = yield* room;
    const news = yield* queue.news(
      capacity,
      Stream.merge(
        SubscriptionRef.changes(machine.holder),
        settings.changes
      ).pipe(
        Stream.mapEffect(() => room),
        Stream.filter((now) => now !== capacity),
        Stream.runHead
      )
    );
    if ((yield* SubscriptionRef.get(machine.holder)) !== repository) {
      yield* idle;
    }
    if (Option.isNone(news)) {
      return;
    }
    const { finished, waiting } = news.value;
    yield* SubscriptionRef.update(known, (now) => ({
      over: new Set([
        ...now.over,
        ...finished.flatMap(({ runnerName }) => runnerName ?? []),
      ]),
      waiting: waiting ?? now.waiting,
    }));
    yield* Effect.forEach(finished, (event) => tell(repository, event), {
      discard: true,
    });
  });

  const work = Effect.gen(function* work() {
    yield* SubscriptionRef.changes(known).pipe(
      Stream.filter(({ waiting }) => waiting > 0),
      Stream.runHead
    );
    if (!(yield* settings.get).take_jobs) {
      // Given before jobs were turned off: GitHub takes it back when no runner comes.
      yield* Effect.sleep(AGAIN);
      return;
    }
    const ran = yield* Effect.acquireUseRelease(
      SubscriptionRef.set(machine.holder, repository),
      () => oneJob(repository, queue),
      () =>
        SubscriptionRef.set(machine.holder, undefined).pipe(
          Effect.andThen(idle)
        )
    ).pipe(machine.free.withPermits(1));
    if (Option.isNone(ran)) {
      yield* Effect.logWarning(
        `a machine for ${repository} ran no job; the next try is in ${AGAIN}`
      );
      yield* Effect.sleep(AGAIN);
      return;
    }
    // Until GitHub says so, a job that was quick may still count as waiting, and would start an empty
    // machine.
    yield* SubscriptionRef.changes(known).pipe(
      Stream.filter(({ over }) => over.has(ran.value)),
      Stream.runHead,
      Effect.timeoutOption(WORD_WITHIN)
    );
    yield* SubscriptionRef.update(known, ({ waiting }) => ({
      over: new Set<string>(),
      waiting,
    }));
  });

  return yield* Effect.raceFirst(Effect.forever(listen), Effect.forever(work));
});

/** One repository's listener for as long as the worker runs, begun again whenever it fails. */
const listener = Effect.fnUntraced(function* listener(
  options: JobsOptions,
  repository: string,
  machine: Machine
) {
  let pause = FIRST_PAUSE_MS;
  while (true) {
    const began = yield* Clock.currentTimeMillis;
    const why = yield* Effect.scoped(served(options, repository, machine)).pipe(
      Effect.as("It ended by itself."),
      Effect.catch(({ message }) => Effect.succeed(message)),
      Effect.catchDefect(() =>
        Effect.succeed(
          "Something went wrong in the worker itself; its log says more."
        )
      )
    );
    yield* show(repository, { state: "failing", why });
    yield* sayOnChange(`listening for ${repository}'s jobs`, why);
    if ((yield* Clock.currentTimeMillis) - began > WELL_MS) {
      pause = FIRST_PAUSE_MS;
    }
    yield* Effect.sleep(pause);
    pause = Math.min(pause * 2, MOST_PAUSE_MS);
  }
});

/** Every repository's listener, and the page's news. */
export const jobsLive = (options: JobsOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* jobs() {
      const { rows } = yield* Board;
      const machine = {
        free: yield* Semaphore.make(1),
        holder: yield* SubscriptionRef.make<string | undefined>(undefined),
      };
      for (const repository of options.repositories) {
        yield* listener(options, repository, machine).pipe(Effect.forkScoped);
      }
      let told = yield* SubscriptionRef.get(rows);
      yield* SubscriptionRef.changes(rows).pipe(
        Stream.runForEach((now) => {
          const changed = [...now].filter(
            ([name, row]) => told.get(name) !== row
          );
          told = now;
          return Effect.forEach(
            changed,
            ([repository, { state }]) =>
              raise(statusChanged, {
                repository: shortOf(repository),
                state,
              }).pipe(sayingChanges("telling the page"), Effect.ignore),
            { discard: true }
          );
        }),
        Effect.forkScoped
      );
    })
  );

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const { label, rows } = yield* Board;
    return {
      label,
      repositories: [...(yield* SubscriptionRef.get(rows)).values()],
    };
  })
);
export const jobFinishedLive = implement(jobFinished, (event) =>
  Effect.succeed(event)
);
export const statusChangedLive = implement(statusChanged, (event) =>
  Effect.succeed(event)
);
