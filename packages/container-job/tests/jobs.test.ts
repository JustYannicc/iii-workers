import assert from "node:assert/strict";

import { Deferred, Duration, Effect, Exit, Fiber, Option, Scope } from "effect";
import { test } from "vitest";

import { makeJobs, newProgress, waitFor, working } from "../src/jobs.ts";
import type { ProgressState } from "../src/jobs.ts";

const registry = makeJobs<string, string, ProgressState>();
const jobFor = (work: Effect.Effect<string, string>) => ({
  id: "same",
  event: "test.job",
  progress: newProgress(),
  limit: Duration.minutes(1),
  work,
  timeout: () => "timeout",
  failure: (error: string | undefined, stopped: boolean) =>
    error ?? (stopped ? "stopped" : "failed"),
  complete: (value: string) => Effect.succeed(value),
  failed: () => Effect.void,
  retain: () => Duration.minutes(1),
});

test("concurrent callers share the job until completion, including while the result is being kept", async () => {
  await Effect.runPromise(
    Effect.gen(function* joined() {
      const jobs = yield* registry;
      const entered = yield* Deferred.make<undefined>();
      const stored = yield* Deferred.make<string>();
      let starts = 0;
      const ask = jobs.start({
        ...jobFor(
          Effect.sync(() => {
            starts += 1;
            return "made";
          })
        ),
        complete: () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(stored))
          ),
      });
      const [one, two] = yield* Effect.all([ask, ask], { concurrency: 2 });
      assert.equal(one.job, two.job);
      assert.notEqual(one.started, two.started);
      yield* Deferred.await(entered);
      assert.equal(starts, 1);
      yield* jobs.forget("same", Duration.zero);
      const poll = yield* ask;
      assert.equal(poll.job, one.job);
      assert.ok(Option.isNone(yield* waitFor(poll.job, 0)));
      const snapshot = working(poll.job);
      assert.equal(snapshot.status, "working");
      yield* Deferred.succeed(stored, "kept");
      assert.equal(yield* Deferred.await(one.job.result), "kept");
      assert.equal((yield* ask).started, false);
      yield* jobs.forget("same", Duration.zero);
      assert.ok(Option.isNone(yield* jobs.find("same")));
    }).pipe(Effect.scoped)
  );
});

test("a job timeout is remembered until the worker's failure retry interval", async () => {
  await Effect.runPromise(
    Effect.gen(function* timedOut() {
      const jobs = yield* registry;
      const { job } = yield* jobs.start({
        ...jobFor(Effect.never),
        limit: Duration.zero,
      });
      assert.equal(yield* Effect.flip(Deferred.await(job.result)), "timeout");
      yield* jobs.forget(job.id, Duration.zero, Duration.minutes(1));
      assert.ok(Option.isSome(yield* jobs.find(job.id)));
      yield* jobs.forget(job.id, Duration.minutes(1), Duration.zero);
      assert.ok(Option.isNone(yield* jobs.find(job.id)));
    }).pipe(Effect.scoped)
  );
});

test("closing one worker releases its waiters without stopping another worker's job", async () => {
  await Effect.runPromise(
    Effect.gen(function* stopped() {
      const first = yield* Scope.make();
      const jobs = yield* Scope.provide(registry, first);
      const other = yield* registry;
      const entered = yield* Deferred.make<undefined>();
      const { job } = yield* jobs.start(
        jobFor(
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never)
          )
        )
      );
      yield* Deferred.await(entered);
      const next = yield* other.start(jobFor(Effect.succeed("other")));
      yield* Scope.close(first, Exit.void);
      assert.equal(yield* Effect.flip(Deferred.await(job.result)), "stopped");
      assert.equal(yield* Deferred.await(next.job.result), "other");
    }).pipe(Effect.scoped)
  );
});

test("shutdown finishes failure reporting before releasing waiters", async () => {
  await Effect.runPromise(
    Effect.gen(function* reportingFailure() {
      const scope = yield* Scope.make();
      const jobs = yield* Scope.provide(registry, scope);
      const entered = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const closed = yield* Deferred.make<string>();
      const { job } = yield* jobs.start({
        ...jobFor(Effect.fail("failed")),
        failed: (reason) =>
          Effect.gen(function* close() {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            yield* Deferred.succeed(closed, reason);
          }),
      });
      yield* Deferred.await(entered);
      const stopping = yield* Effect.forkChild(Scope.close(scope, Exit.void), {
        startImmediately: true,
      });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(stopping);
      assert.ok(
        Deferred.isDoneUnsafe(closed),
        "failure reporting was interrupted"
      );
      assert.equal(yield* Deferred.await(closed), "failed");
      assert.equal(yield* Effect.flip(Deferred.await(job.result)), "failed");
    })
  );
});
