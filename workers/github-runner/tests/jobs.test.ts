// The whole worker but for the engine and the machine: jobs pushed at a stand-in of GitHub's queue.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Redacted, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { jobFinished, status, statusChanged } from "../src/contracts.ts";
import {
  boardOf,
  jobFinishedLive,
  jobsLive,
  statusChangedLive,
  statusLive,
} from "../src/jobs.ts";
import { registrationsAt } from "../src/registration.ts";
import { settings } from "../src/settings.ts";
import { Machines } from "../src/vm.ts";
import type { Ended } from "../src/vm.ts";
import { startGitHub } from "./github-stand-in.ts";
import { startConnect } from "./machine-stand-in.ts";

const REPOSITORY = "Ada/jobs";
type GitHub = Awaited<ReturnType<typeof startGitHub>>;
type Run = (github: GitHub, jit: string) => Effect.Effect<Ended>;

/** A machine whose runner takes the waiting job, as GitHub's runner does with its registration. */
const works: Run = (github, jit) =>
  Effect.sync(() => (github.take(jit.replace("jit-", "")) ? "ran" : "failed"));

const started = async (
  options: {
    readonly refusal?: string;
    readonly repositories?: readonly string[];
    readonly run?: Run;
    readonly takeJobs?: boolean;
  } = {}
) => {
  const github = await startGitHub();
  const connect = await startConnect();
  if (options.refusal !== undefined) {
    connect.refusals.push({ error: options.refusal, status: 409 });
  }
  const told: unknown[] = [];
  const lines: string[] = [];
  const ran: string[] = [];
  const given = {
    api: github.api,
    label: "iii",
    repositories: options.repositories ?? [REPOSITORY],
  };
  const machines = Layer.succeed(Machines, {
    run: (repository, jit) =>
      Effect.suspend(() => {
        ran.push(repository);
        return (options.run ?? works)(github, Redacted.value(jit));
      }),
  });
  const layer = Layer.mergeAll(
    serve(statusLive, jobFinishedLive, statusChangedLive),
    jobsLive(given)
  ).pipe(
    Layer.provide(boardOf(given)),
    Layer.provide([
      registrationsAt(connect.socket),
      machines,
      FetchHttpClient.layer,
    ]),
    Layer.provide(settings.of({ take_jobs: options.takeJobs ?? true })),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          Effect.sync(() => {
            if (made.functionId === jobFinished.id) {
              told.push(made.payload);
            }
            lines.push(JSON.stringify(made.payload));
          }).pipe(Effect.andThen(proceed)),
        name: manifest.name,
        observed: (id) => id === jobFinished.id || id === statusChanged.id,
        onEvent: (event) => {
          lines.push(JSON.stringify(event));
        },
      })
    )
  );
  const scope = await Effect.runPromise(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope));
  const stop = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  onTestFinished(stop);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(context)));
  const row = async (repository = REPOSITORY) => {
    const { repositories } = await run(call(status, {}));
    return repositories.find((each) => each.repository === repository);
  };
  const isAt = async (state: string) => {
    const shown = await row();
    return shown?.state === state;
  };
  const why = async () => {
    const shown = await row();
    return shown?.why ?? "";
  };
  const until = async (
    what: string,
    done: () => boolean | Promise<boolean>
  ) => {
    await run(
      waitFor(
        what,
        Effect.promise(async () => await done()),
        { within: "8 seconds" }
      )
    );
  };
  await until(
    "the listener",
    () => github.capacities.length > 0 || connect.asked.length > 0
  );
  return { connect, github, isAt, lines, ran, row, stop, told, until, why };
};

test("a pushed job runs in a machine, GitHub's word on it is told once, and nothing stays registered", async () => {
  const { connect, github, isAt, lines, ran, row, told, until } =
    await started();
  github.push("build");
  await until("the job's end", () => told.length > 0);
  assert.deepEqual(told, [
    {
      event_id: "id-build",
      repository: "jobs",
      result: "succeeded",
      run_id: 77,
    },
  ]);
  assert.deepEqual(ran, [REPOSITORY]);
  await until("the listener's return", async () => await isAt("waiting"));
  const shown = await row();
  assert.deepEqual(
    { ...shown?.last_job, finished_at: "" },
    { finished_at: "", job: "build", result: "succeeded", run_id: 77 }
  );
  assert.equal(github.runners.size, 0);
  assert.deepEqual(connect.asked, [
    `POST /runner-registration {"repository":"${REPOSITORY}"}`,
  ]);
  for (const secret of [connect.token, ...github.secrets]) {
    assert.ok(!lines.some((line) => line.includes(secret)));
  }
});

test("jobs run one after the other, each in a machine of its own", async () => {
  const { github, ran, told, until } = await started();
  for (const name of ["one", "two", "three"]) {
    github.push(name);
  }
  await until("all three", () => told.length === 3);
  assert.equal(ran.length, 3);
  assert.ok(github.capacities.every((capacity) => capacity <= 1));
});

test("while one repository has the machine, no other is given a job", async () => {
  const release = Promise.withResolvers<undefined>();
  const { github, ran, until } = await started({
    repositories: [REPOSITORY, "Ada/other"],
    run: (hub, jit) =>
      Effect.promise(async () => {
        await release.promise;
      }).pipe(Effect.andThen(works(hub, jit))),
  });
  // Its poll is held open, and GitHub would go by the room it named when it began.
  await until("the other listener", () => github.otherCapacities.length === 1);
  github.push("long");
  await until("the machine", () => ran.length === 1);
  await until(
    "the other listener to say it has no room",
    () => github.otherCapacities.length === 2
  );
  release.resolve(undefined);
  await until(
    "it to have room again",
    () => github.otherCapacities.length === 3
  );
  assert.deepEqual(github.otherCapacities, [1, 0, 1]);
  assert.deepEqual(ran, [REPOSITORY]);
});

test("a repository somebody made public runs nothing more", async () => {
  const { github, isAt, ran, until, why } = await started();
  github.state.public = true;
  github.push("build");
  await until("the refusal", async () => await isAt("failing"));
  assert.match(await why(), /public/u);
  assert.deepEqual(ran, []);
  assert.equal(github.runners.size, 0);
});

test("turned off, it says it has no room, and no job reaches it", async () => {
  const { github, isAt, ran, until } = await started({
    takeJobs: false,
  });
  github.push("later");
  await until("some polls", () => github.capacities.length > 2);
  assert.deepEqual([...new Set(github.capacities)], [0]);
  assert.deepEqual(ran, []);
  assert.ok(await isAt("paused"));
});

test("a machine that could not start leaves no runner behind", async () => {
  const { github, ran, until } = await started({
    run: () => Effect.succeed("later"),
  });
  github.push("build");
  await until("the try", () => ran.length === 1 && github.runners.size === 0);
  assert.ok(
    github.calls.some((made) =>
      made.startsWith("DELETE /tenant/_apis/distributedtask/pools/0/agents/")
    )
  );
});

test("a job GitHub took back before a runner had it is told to nobody", async () => {
  const { github, told, until } = await started({
    run: (hub) =>
      Effect.sync(() => {
        hub.withdraw();
        return "failed";
      }),
  });
  github.push("build");
  await until("its end", () =>
    github.jobs.every(({ state }) => state === "over")
  );
  const from = github.capacities.length;
  await until("the news to be read", () => github.capacities.length > from + 1);
  assert.deepEqual(told, []);
});

test("why connect gives nothing is shown in words, and nothing is asked of GitHub", async () => {
  for (const [error, word] of [
    ["not-connected", /Connections page/u],
    ["not-private", /public/u],
    ["repository-changed", /renamed/u],
    ["sign-in-again", /Sign in again/u],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { connect, github, isAt, until, why } = await started({
      refusal: error,
    });
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await until("the reason", async () => await isAt("failing"));
    // eslint-disable-next-line no-await-in-loop -- one after the other
    assert.match(await why(), word);
    assert.deepEqual(github.calls, []);
    assert.equal(connect.asked.length, 1);
  }
});

test("a stopped worker gives its session back", async () => {
  const { github, stop, until } = await started();
  await until("the session", () => github.state.sessionOpen);
  await stop();
  assert.equal(github.state.sessionOpen, false);
});

test("a listener that fails says why, and nobody is told what GitHub answered", async () => {
  const { connect, github, isAt, lines, until, why } = await started();
  github.instead.set("/queue/messages", { status: 500, times: 1 });
  await until("the failure", async () => await isAt("failing"));
  assert.equal(await why(), "GitHub answered 500: waiting for jobs");
  assert.equal(github.state.sessionOpen, false);
  for (const secret of [connect.token, ...github.secrets]) {
    assert.ok(!lines.some((line) => line.includes(secret)));
  }
});
