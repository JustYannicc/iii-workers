import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import type { Scope } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  NoModelChosen,
  NoSuchProject,
  projects,
  start,
  status,
  T3Away,
  T3Refused,
  threads,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { socketAddress } from "../src/t3/address.ts";
import { t3Layer } from "../src/t3/t3.ts";
import {
  projectsLive,
  startLive,
  statusLive,
  threadsLive,
} from "../src/threads.ts";
import { project, standIn, thread } from "./stand-in.ts";

const projectNamed = (id: string, title: string) => ({
  ...project,
  id,
  title,
  workspaceRoot: `/work/${id}`,
});

const connected = call(status, {}).pipe(
  Effect.map((answer) => answer.connected)
);

/** Waits until `check` answers true; a failure on the way (T3 not there yet) is a no. */
const until = <E>(what: string, check: Effect.Effect<boolean, E, IIIWorker>) =>
  Effect.context<IIIWorker>().pipe(
    Effect.flatMap((context) =>
      waitFor(
        what,
        check.pipe(
          Effect.orElseSucceed(() => false),
          Effect.provide(context)
        )
      )
    )
  );

const failing = (input: typeof start.input.Type) =>
  Effect.flip(call(start, input));

/** Runs `effect` against a worker whose T3 is `url`, with `token()` read for each connection. */
const against =
  (
    url: string | undefined,
    token: () => string,
    chosen?: { readonly model: string; readonly provider: string }
  ) =>
  <A, E>(
    effect: (
      events: readonly WideEvent[]
    ) => Effect.Effect<A, E, IIIWorker | Scope.Scope>
  ) => {
    const events: WideEvent[] = [];
    return effect(events).pipe(
      Effect.provide(
        serve(statusLive, projectsLive, threadsLive, startLive).pipe(
          Layer.provide(
            t3Layer({
              address: socketAddress(url),
              token: Effect.sync(() => Redacted.make(token())),
            })
          ),
          Layer.provide(
            settings.of({
              model: chosen?.model ?? "",
              provider: chosen?.provider ?? "",
              token: "secret://T3",
            })
          ),
          Layer.provideMerge(
            testLayer({
              name: "t3-code",
              onEvent: (event) => {
                events.push(event);
              },
            })
          )
        )
      )
    );
  };

const run = async <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  await Effect.runPromise(Effect.scoped(effect));

test("an address becomes T3's socket, and nothing else does", () => {
  assert.equal(
    socketAddress("http://127.0.0.1:3773"),
    "ws://127.0.0.1:3773/ws?orchestrationProtocol=2"
  );
  assert.equal(
    socketAddress("https://example.com/some/page"),
    "wss://example.com/ws?orchestrationProtocol=2"
  );
  assert.equal(
    socketAddress("unix:/run/t3-bridge/t3.sock"),
    "ws+unix:/run/t3-bridge/t3.sock:/ws?orchestrationProtocol=2"
  );
  for (const nothing of [undefined, "", "t3.sock", "file:///etc/passwd"]) {
    assert.equal(socketAddress(nothing), undefined);
  }
});

test("lists T3's projects and threads, and a refresh of one folder keeps its threads", async () => {
  await run(
    Effect.gen(function* listing() {
      const t3 = yield* standIn({ token: () => "good" });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        Effect.gen(function* asking() {
          const named = call(projects, {}).pipe(
            Effect.map((answer) => answer.projects.map(({ name }) => name))
          );
          yield* until(
            "the renamed project",
            named.pipe(Effect.map((names) => names.includes("demo, renamed")))
          );
          const listed = yield* call(threads, {});
          assert.deepEqual(listed, {
            threads: [
              {
                project_id: "p-demo",
                status: "completed",
                thread_id: "th-1",
                title: "First thread",
                updated_at: thread.updatedAt,
                waits_for_answer: false,
              },
            ],
            total: 1,
          });
        })
      );
    })
  );
});

test("a sub-agent's thread is not listed, and a change T3 sends is", async () => {
  await run(
    Effect.gen(function* changing() {
      const t3 = yield* standIn({ token: () => "good" });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          t3.send({
            kind: "thread.updated",
            location: "active",
            sequence: 40,
            thread: {
              ...thread,
              id: "th-child",
              lineage: { parentThreadId: "th-1" },
            },
          });
          t3.send({ kind: "something-newer", sequence: 41 });
          t3.send({
            kind: "thread.updated",
            location: "active",
            sequence: 42,
            thread: {
              ...thread,
              pendingRuntimeRequest: { id: "ask-1", kind: "user_input" },
              status: "waiting",
            },
          });
          const waiting = call(threads, {}).pipe(
            Effect.map((answer) =>
              answer.threads.map((row) => [row.thread_id, row.waits_for_answer])
            )
          );
          yield* until(
            "the thread that waits",
            waiting.pipe(Effect.map((rows) => rows[0]?.[1] === true))
          );
          assert.deepEqual(yield* waiting, [["th-1", true]]);
        })
      );
    })
  );
});

test("comes back by itself after T3 was away, with the token as it is then", async () => {
  await run(
    Effect.gen(function* returning() {
      let taken = "first";
      let held = "first";
      const t3 = yield* standIn({ token: () => taken });
      yield* against(
        t3.url,
        () => held
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          taken = "second";
          t3.drop();
          yield* until(
            "the refusal",
            call(status, {}).pipe(
              Effect.map((answer) => answer.reason === "refused")
            )
          );
          const listed = yield* Effect.result(call(threads, {}));
          assert.ok(
            listed._tag === "Failure" && listed.failure instanceof T3Away
          );
          assert.equal(listed.failure.reason, "refused");
          held = "second";
          yield* until("the new connection", connected);
        })
      );
    })
  );
});

test("without an address it says off and asks nobody", async () => {
  await run(
    against(
      undefined,
      () => "good"
    )(() =>
      Effect.gen(function* asking() {
        const answer = yield* call(status, {});
        assert.equal(answer.connected, false);
        assert.equal(answer.reason, "off");
      })
    )
  );
});

test("starts a thread with the chosen agent, and the same request again is the same command", async () => {
  await run(
    Effect.gen(function* starting() {
      const t3 = yield* standIn({ token: () => "good" });
      yield* against(t3.url, () => "good", {
        model: "from-settings",
        provider: "codex",
      })((events) =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          const request = {
            message: "Fix the build\nand say how",
            project: "/work/demo",
            request_id: "mine",
          };
          assert.deepEqual(yield* call(start, request), {
            already_started: false,
            thread_id: "th-new",
          });
          yield* call(start, request);
          yield* call(start, {
            message: "Something else",
            model: "m",
            project: "p-demo",
            provider: "claudeAgent",
            title: "Named",
            worktree: "main",
          });
          const launched = t3.asked
            .filter(({ tag }) => tag === "orchestration.launchThread")
            .map(({ payload }) => payload);
          assert.deepEqual(launched[0], launched[1]);
          assert.partialDeepStrictEqual(launched[0], {
            generateTitle: true,
            initialMessage: { attachments: [], text: request.message },
            modelSelection: { instanceId: "codex", model: "from-settings" },
            projectId: "p-demo",
            title: "Fix the build",
            workspaceStrategy: { type: "root" },
          });
          assert.partialDeepStrictEqual(launched[2], {
            generateTitle: false,
            modelSelection: { instanceId: "claudeAgent", model: "m" },
            title: "Named",
            workspaceStrategy: { baseRef: "main", type: "worktree" },
          });
          // The message is the person's: the event names the thread and the agent only.
          assert.ok(!JSON.stringify(events).includes("Fix the build"));
        })
      );
    })
  );
});

test("says which project or model is missing, and what T3 refused by its kind only", async () => {
  await run(
    Effect.gen(function* refusing() {
      const t3 = yield* standIn({
        answer: (asked) =>
          asked.tag === "orchestration.subscribeShell"
            ? {
                stream: [
                  {
                    kind: "snapshot",
                    snapshot: {
                      archivedThreads: [],
                      projects: [
                        projectNamed("a", "twin"),
                        projectNamed("b", "twin"),
                      ],
                      threads: [],
                    },
                  },
                ],
              }
            : {
                fail: {
                  _tag: "OrchestrationV2ThreadLaunchError",
                  message: "branch secret-plan is gone",
                },
              },
        token: () => "good",
      });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          const twins = yield* failing({ message: "x", project: "twin" });
          assert.ok(twins instanceof NoSuchProject);
          assert.equal(twins.found, 2);
          assert.ok(
            (yield* failing({ message: "x", project: "a" })) instanceof
              NoModelChosen
          );
          const refused = yield* failing({
            message: "x",
            model: "m",
            project: "a",
            provider: "codex",
          });
          assert.ok(refused instanceof T3Refused);
          assert.equal(refused.refusal, "OrchestrationV2ThreadLaunchError");
          assert.ok(!JSON.stringify(refused).includes("secret-plan"));
        })
      );
    })
  );
});
