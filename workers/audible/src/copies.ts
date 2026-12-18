// audible::book::download: a copy outlives the call that asked for it. A copy is of one book for one
// account in one marketplace (src/files.ts keeps it under all three), the account by connect's
// `account_id`, so a call that names none and one that names the default account share it, and so
// do calls before and after the account is renamed. One copy
// per place runs at a time; every call for it waits on the same one, up to its wait, and then
// answers `working` with the stage. Another account, or the same one in another marketplace,
// never joins it nor is served from it.
// Copies under way live in this process: a restart cuts them, and the next call starts over. A
// finished copy is in storage, so asking again is a read. A failed one is remembered for a while,
// so a caller that only ever asks with a short wait still learns that it failed, and why.
import { Deferred, Duration, Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger, implement } from "iii-effect";

import { downloadBook } from "./contracts.ts";
import type { Copy, DownloadFailed, Failure } from "./contracts.ts";
import { failed as copyFailed } from "./copy-failures.ts";
import { copyBook } from "./download.ts";
import type { Stage } from "./download.ts";
import { folderOf, storedCopy } from "./files.ts";
import type { Place } from "./files.ts";
import { note, service } from "./service.ts";
import { settings } from "./settings.ts";

type CopyFailure = DownloadFailed | typeof Failure.Type;

interface Job {
  stage: Stage;
  readonly started: number;
  readonly done: Deferred.Deferred<Copy, CopyFailure>;
}

/** How long a failed copy is answered from memory before a call tries it again. */
const REMEMBER_FAILURE_MS = 10 * 60_000;

const jobs = new Map<string, Job>();
const failures = new Map<
  string,
  { readonly at: number; readonly failure: CopyFailure }
>();

const recentFailure = (id: string): CopyFailure | null => {
  const found = failures.get(id);
  if (found === undefined) {
    return null;
  }
  if (Date.now() - found.at > REMEMBER_FAILURE_MS) {
    failures.delete(id);
    return null;
  }
  return found.failure;
};

/** Start a copy of one book in the background, as the one job for its place. */
const start = (id: string, place: Place) =>
  Effect.gen(function* starting() {
    const done = yield* Deferred.make<Copy, CopyFailure>();
    const job: Job = { done, stage: "licence", started: Date.now() };
    jobs.set(id, job);
    failures.delete(id);
    const run = copyBook(place, (stage) =>
      Effect.sync(() => {
        job.stage = stage;
      })
    ).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => failures.set(id, { at: Date.now(), failure }))
      ),
      Effect.exit,
      Effect.flatMap((exit) => Deferred.done(done, exit)),
      // Only this job's own entry: a fresh copy may have taken the place meanwhile.
      Effect.ensuring(
        Effect.sync(() => {
          if (jobs.get(id) === job) {
            jobs.delete(id);
          }
        })
      ),
      // Its own wide event: the invocation that started it may have answered long before.
      withLogger("audible::book::download#copy", {
        fields: {
          audible: { asin: place.asin, marketplace: place.marketplace },
        },
      })
    );
    // The copy belongs to no call: it runs on after this invocation answers.
    yield* Effect.forkDetach(run);
    return job;
  });

export const downloadBookLive = implement(
  downloadBook,
  ({ account, asin, fresh, marketplace, wait_seconds }) =>
    Effect.gen(function* downloading() {
      const log = yield* EvlogLogger;
      const current = yield* settings.get;
      yield* note({ asin, fresh: fresh ?? false, marketplace });
      // The account by connect's id, so the default left unnamed, and a renamed account, are
      // keyed as the account they are. Its name is what the calls to Audible use.
      const { account: named, account_id: accountId } =
        yield* service.find(account);
      if (accountId === undefined) {
        return yield* Effect.fail(copyFailed(asin, "noAccountId"));
      }
      const place: Place = {
        account: named,
        accountId,
        asin,
        marketplace: marketplace ?? "us",
      };
      const id = folderOf(place);
      const whose = { account: named, account_id: accountId };

      let job = jobs.get(id);
      if (job === undefined && fresh !== true) {
        const failed = recentFailure(id);
        if (failed !== null) {
          log.set({ audible: { remembered: true } });
          return yield* Effect.fail(failed);
        }
        const stored = yield* storedCopy(current.bucket, current.prefix, place);
        if (Option.isSome(stored)) {
          log.set({ audible: { cached: true } });
          return { ...stored.value, ...whose, status: "done" as const };
        }
        // Another call may have started the copy while storage was asked.
        job = jobs.get(id);
      }
      // A copy under way is joined, even by a call that asks for a fresh one.
      job ??= yield* start(id, place);

      const waited = yield* Deferred.await(job.done).pipe(
        Effect.timeoutOption(
          Duration.seconds(wait_seconds ?? current.waitSeconds)
        )
      );
      if (Option.isSome(waited)) {
        return { ...waited.value, ...whose, status: "done" as const };
      }
      log.set({ audible: { stage: job.stage } });
      return {
        asin,
        elapsed_seconds: Math.round((Date.now() - job.started) / 1000),
        stage: job.stage,
        status: "working" as const,
      };
    })
);
