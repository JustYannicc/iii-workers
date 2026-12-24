// One repository's listener: what GitHub says of its jobs goes onto the board. It starts no job, so
// one that fails takes none down with it.
import {
  Cause,
  Clock,
  Effect,
  Option,
  Schedule,
  Stream,
  SubscriptionRef,
} from "effect";
import { isObserved, raise, sayingChanges, sayOnChange } from "iii-effect";

import { openQueue } from "./actions.ts";
import type { JobEvent } from "./actions.ts";
import { Board, change, countsOf, roomFor, shortOf } from "./board.ts";
import { jobFinished } from "./contracts.ts";
import { nameOf } from "./name-of.ts";
import { settings } from "./settings.ts";

/** One that failed begins again after this long, then twice as long each time, up to the most. */
const FIRST_PAUSE_MS = 30_000;
const MOST_PAUSE_MS = 600_000;
/** One that listened this long was well: the next failure is a new one. */
const WELL_MS = 300_000;
/** The longest a job from before a restart counts as at work without GitHub's word on it. */
const INHERITED_MS = 7_200_000;

export interface Listening {
  /** GitHub's API; a stand-in's in tests. */
  readonly api: string;
  readonly label: string;
  /** The first pause before a request that failed is made again. */
  readonly retryMs?: number;
}

/** The end of a job as a person sees it. */
const endOf = (event: JobEvent, now: number) => ({
  finished_at: new Date(now).toISOString(),
  job: event.jobDisplayName ?? "",
  result: event.result ?? "unknown",
  run_id: event.workflowRunId ?? 0,
});

const tell = Effect.fnUntraced(function* tell(
  repository: string,
  event: JobEvent
) {
  if (!(yield* isObserved(jobFinished))) {
    return;
  }
  const { job, result, run_id } = endOf(event, 0);
  yield* raise(jobFinished, {
    event_id: event.jobId ?? `${run_id}/${job}`,
    repository: shortOf(repository),
    result,
    run_id,
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 3 }),
    sayingChanges("telling that a job is over"),
    // Said in the log. The next news matters more than one that nobody can be told.
    Effect.ignore
  );
});

const listened = Effect.fnUntraced(function* listened(
  { api, label, retryMs }: Listening,
  repository: string
) {
  const { state } = yield* Board;
  const queue = yield* openQueue({
    api,
    label,
    owner: "iii-github-runner",
    repository,
    retryMs,
  });
  const { holder } = yield* SubscriptionRef.get(state);
  const opened = yield* Clock.currentTimeMillis;
  yield* change(repository, (known) => ({
    ...countsOf(known, queue.counts),
    failing: null,
    // One that runs although this worker has started none was started before it did.
    inheritedUntil:
      queue.counts.running > 0 && holder !== repository && known.servedAt === 0
        ? opened + INHERITED_MS
        : 0,
    queue,
  }));
  yield* sayOnChange(`listening for ${repository}'s jobs`, undefined);
  const room = Effect.gen(function* room() {
    const { take_jobs } = yield* settings.get;
    return roomFor(yield* SubscriptionRef.get(state), repository, {
      now: yield* Clock.currentTimeMillis,
      takeJobs: take_jobs,
    });
  });
  const once = Effect.gen(function* once() {
    const capacity = yield* room;
    const news = yield* queue.news(
      capacity,
      Stream.merge(SubscriptionRef.changes(state), settings.changes).pipe(
        Stream.mapEffect(() => room),
        Stream.filter((now) => now !== capacity),
        Stream.runHead
      )
    );
    if (Option.isNone(news)) {
      return;
    }
    const { counts, finished, taken } = news.value;
    const heard = yield* Clock.currentTimeMillis;
    const last = finished.at(-1);
    // First the board: a slow observer holds up no job.
    yield* change(repository, (known) => ({
      ...countsOf(known, counts),
      lastJob: last === undefined ? known.lastJob : endOf(last, heard),
      // Only the runner of the last job is ever looked for.
      over: new Set(
        [
          ...known.over,
          ...finished.flatMap(({ runnerName }) => runnerName ?? []),
        ].slice(-8)
      ),
    }));
    yield* Effect.forEach(finished, (event) => tell(repository, event), {
      discard: true,
    });
    // Last: until it is taken off, GitHub tells it again.
    yield* taken;
  });
  return yield* Effect.forever(once);
});

/** Listens for as long as the worker runs, beginning again whenever that fails. */
export const listener = Effect.fnUntraced(function* listener(
  options: Listening,
  repository: string
) {
  let pause = FIRST_PAUSE_MS;
  while (true) {
    const began = yield* Clock.currentTimeMillis;
    const why = yield* Effect.scoped(listened(options, repository)).pipe(
      Effect.catch(({ message }) => Effect.succeed(message)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(
              `Something broke in the worker itself (${nameOf(cause)}).`
            )
      )
    );
    yield* change(repository, () => ({ failing: why, queue: null }));
    yield* sayOnChange(`listening for ${repository}'s jobs`, why);
    if ((yield* Clock.currentTimeMillis) - began > WELL_MS) {
      pause = FIRST_PAUSE_MS;
    }
    yield* Effect.sleep(pause);
    pause = Math.min(pause * 2, MOST_PAUSE_MS);
  }
});
