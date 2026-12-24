// GitHub's three tokens, each renewed when it ends, and failures that repeat none of them.
import assert from "node:assert/strict";

import { Effect, Option, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import { openQueue } from "../src/actions.ts";
import type { Queue } from "../src/actions.ts";
import { registrationsAt } from "../src/registration.ts";
import { startGitHub } from "./github-stand-in.ts";
import { startConnect } from "./machine-stand-in.ts";

const world = async () => {
  const github = await startGitHub();
  const connect = await startConnect();
  const during = async <A, E>(
    then: (queue: Queue) => Effect.Effect<A, E>,
    tracer?: Tracer.Tracer
  ) =>
    await Effect.runPromise(
      Effect.result(
        Effect.scoped(
          openQueue({
            api: github.api,
            label: "iii",
            owner: "test",
            repository: "Ada/jobs",
            retryMs: 2,
          }).pipe(Effect.flatMap(then))
        ).pipe(
          Effect.provide([
            registrationsAt(connect.socket),
            FetchHttpClient.layer,
          ])
        )
      ).pipe(
        tracer === undefined
          ? (effect) => effect
          : Effect.provideService(Tracer.Tracer, tracer)
      )
    );
  return { connect, during, github };
};

test("a scale set is made once and found again, and the session is given back", async () => {
  const { during, github } = await world();
  for (const _ of [1, 2]) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { _tag } = await during(() => Effect.void);
    assert.equal(_tag, "Success");
    assert.equal(github.state.sessionOpen, false);
  }
  assert.equal(
    github.calls.filter(
      (made) => made === "POST /tenant/_apis/runtime/runnerscalesets"
    ).length,
    1
  );
});

test("an access that ends is bought again with the same registration", async () => {
  const { connect, during, github } = await world();
  github.state.accessMs = 1000;
  const done = await during((queue) =>
    queue.oneJob("a").pipe(Effect.andThen(queue.oneJob("b")))
  );
  assert.equal(done._tag, "Success");
  assert.ok(
    github.calls.filter((made) => made === "POST /actions/runner-registration")
      .length > 3
  );
  assert.equal(connect.asked.length, 1);
});

test("GitHub's own trouble keeps a registration, and a refusal of it asks for a new one", async () => {
  for (const [status, times, asked] of [
    [500, 5, 1],
    [401, 1, 2],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { connect, during, github } = await world();
    github.state.accessMs = 1000;
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const done = await during((queue) =>
      Effect.gen(function* twice() {
        github.instead.set("/actions/runner-registration", { status, times });
        const first = yield* Effect.result(queue.oneJob("a"));
        assert.equal(first._tag, "Failure");
        yield* queue.oneJob("b");
      })
    );
    assert.equal(done._tag, "Success");
    assert.equal(connect.asked.length, asked);
  }
});

test("a queue's key that ended is renewed in the middle of a poll", async () => {
  const { during, github } = await world();
  github.instead.set("/queue/messages", { status: 401, times: 1 });
  github.push("build");
  const done = await during((queue) => queue.news(1, Effect.never));
  assert.ok(done._tag === "Success" && Option.isSome(done.success));
  assert.equal(done.success.value.counts?.waiting, 1);
  assert.ok(github.calls.some((made) => made.startsWith("PATCH ")));
});

test("a failure says GitHub's status and no more, and a redirect is one", async () => {
  for (const [status, end] of [
    [500, "/generatejitconfig"],
    [302, "/generatejitconfig"],
    [403, "/actions/runner-registration"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { connect, during, github } = await world();
    github.instead.set(end, { status, times: 9 });
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const done = await during((queue) => queue.oneJob("a"));
    assert.ok(done._tag === "Failure" && done.failure._tag === "ActionsFailed");
    assert.ok(
      done.failure.message.startsWith(`GitHub answered ${status}: `),
      done.failure.message
    );
    for (const secret of [connect.token, ...github.secrets]) {
      assert.ok(!JSON.stringify(done.failure).includes(secret));
    }
    assert.ok(!github.calls.some((made) => made.endsWith("/elsewhere")));
  }
});

test("no request leaves a span: an address holds a queue's key", async () => {
  const { during, github } = await world();
  const spans: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      spans.push(options.name);
      return new Tracer.NativeSpan(options);
    },
  });
  const done = await during((queue) => queue.oneJob("a"), tracer);
  assert.equal(done._tag, "Success");
  assert.ok(github.calls.length > 4);
  assert.deepEqual(
    spans.filter((name) => name.startsWith("http")),
    []
  );
});

test("news is told again until it is taken off", async () => {
  const { during, github } = await world();
  github.push("build");
  const done = await during((queue) =>
    Effect.gen(function* twice() {
      const [first, second] = [
        yield* queue.news(1, Effect.never),
        yield* queue.news(1, Effect.never),
      ];
      assert.ok(Option.isSome(first) && Option.isSome(second));
      yield* second.value.taken;
      return yield* queue.news(1, Effect.never);
    })
  );
  assert.ok(done._tag === "Success" && Option.isNone(done.success));
});

test("a passing failure is tried again, any other is not", async () => {
  for (const [status, times, calls, ends] of [
    [503, 3, 4, "Success"],
    [429, 1, 2, "Success"],
    [503, 99, 5, "Failure"],
    [403, 99, 1, "Failure"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { during, github } = await world();
    github.instead.set("/generatejitconfig", { status, times });
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { _tag } = await during((queue) => queue.oneJob("a"));
    assert.equal(_tag, ends);
    assert.equal(
      github.calls.filter((made) => made.endsWith("/generatejitconfig")).length,
      calls
    );
  }
});
