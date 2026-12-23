import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import type { Scope } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { chatAbout } from "../src/chat/stock.ts";
import {
  describeStart,
  NoModelChosen,
  NoSuchProject,
  projects,
  start,
  status,
  T3Away,
  T3Refused,
  T3Unanswered,
  threads,
  TooManyThreads,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { socketAddress } from "../src/t3/address.ts";
import { t3Layer } from "../src/t3/t3.ts";
import {
  projectsLive,
  describeStartLive,
  startLive,
  statusLive,
  threadsLive,
} from "../src/threads.ts";
import { project, snapshot, standIn, thread, usual } from "./stand-in.ts";
import type { Answer, Asked } from "./stand-in.ts";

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

/** A chat of iii's, by its title. */
const titleLive = implement(chatAbout, () =>
  Effect.succeed({ meta: { title: "Plan the week" } })
);

const failing = (input: typeof start.input.Type) =>
  Effect.flip(call(start, input));

/** Runs `effect` against a worker whose T3 is `url`, with `token()` read for each connection. */
const against =
  (
    url: string | undefined,
    token: () => string,
    chosen?: { readonly model: string; readonly provider: string },
    caller?: string
  ) =>
  <A, E>(
    effect: (
      events: readonly WideEvent[]
    ) => Effect.Effect<A, E, IIIWorker | Scope.Scope>
  ) => {
    const events: WideEvent[] = [];
    return effect(events).pipe(
      Effect.provide(
        serve(statusLive, projectsLive, threadsLive, startLive, titleLive).pipe(
          Layer.provide(
            t3Layer({
              address: socketAddress(url),
              token: Effect.sync(() => Redacted.make(token())),
            })
          ),
          Layer.provide(
            settings.of({
              agent_threads_daily: 3,
              agent_threads_running: 2,
              model: chosen?.model ?? "",
              project: "",
              shown_days: 7,
              shown_threads: 40,
              provider: chosen?.provider ?? "",
              token: "secret://T3",
            })
          ),
          Layer.provideMerge(
            testLayer({
              caller: { worker: caller ?? "somebody" },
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
  for (const nothing of [
    undefined,
    "",
    "t3.sock",
    "file:///etc/passwd",
    "unix:/run/with space/t3.sock",
  ]) {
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
              lineage: {
                ...thread.lineage,
                parentThreadId: "th-1",
                relationshipToParent: "subagent",
              },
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
          const started = yield* call(start, request);
          assert.equal(started.already_started, false);
          // Not what T3 answers, which could be anything.
          assert.match(started.thread_id, /^iii:[\w-]+$/u);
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
            initialMessage: {
              attachments: [],
              text: `${request.message}

(Started from iii by somebody.)`,
            },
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

const isList = ({ tag }: Asked) => tag === "orchestration.subscribeShell";

test("a defect of T3's own ends in a new connection, not in a frozen list", async () => {
  await run(
    Effect.gen(function* recovering() {
      let isBroken = true;
      const t3 = yield* standIn({
        answer: (asked) =>
          isList(asked) && isBroken ? { breaks: "answer" } : usual(asked),
        token: () => "good",
      });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        Effect.gen(function* asking() {
          yield* until(
            "T3's own error",
            call(status, {}).pipe(
              Effect.map((answer) => answer.reason === "failing")
            )
          );
          isBroken = false;
          yield* until("the new connection", connected);
        })
      );
    })
  );
});

test("a start whose answer is lost says so, and the same request again is the same thread", async () => {
  await run(
    Effect.gen(function* losing() {
      let isLosing = true;
      const t3 = yield* standIn({
        answer: (asked) =>
          !isList(asked) && isLosing ? { breaks: "socket" } : usual(asked),
        token: () => "good",
      });
      yield* against(t3.url, () => "good", { model: "m", provider: "codex" })(
        () =>
          Effect.gen(function* asking() {
            yield* until("the connection", connected);
            const request = { message: "x", project: "p-demo" };
            const lost = yield* failing(request);
            assert.ok(lost instanceof T3Unanswered);
            isLosing = false;
            yield* until(
              "the next connection",
              call(start, { ...request, request_id: lost.request_id }).pipe(
                Effect.as(true)
              )
            );
            const ids = t3.asked
              .filter((asked) => !isList(asked))
              .map(({ payload }) => payload);
            assert.equal(ids.length, 2);
            assert.deepEqual(ids[0], ids[1]);
            // Another caller's request that happens to carry the same id is another one.
            yield* call(start, {
              message: "y",
              project: "p-demo",
              request_id: lost.request_id,
            });
            assert.notDeepEqual(t3.asked.at(-1)?.payload, ids[1]);
          })
      );
    })
  );
});

test("a row T3 has changed hides only itself, and a fork is listed", async () => {
  await run(
    Effect.gen(function* reading() {
      const fork = {
        ...thread,
        id: "th-fork",
        lineage: {
          ...thread.lineage,
          parentThreadId: "th-1",
          relationshipToParent: "fork",
        },
      };
      const t3 = yield* standIn({
        answer: (asked) =>
          isList(asked)
            ? {
                stream: [
                  { kind: "synchronized" },
                  snapshot([project], [{ id: "th-new-shape" }, fork]),
                ],
              }
            : usual(asked),
        token: () => "good",
      });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          const listed = yield* call(threads, {});
          assert.deepEqual(
            listed.threads.map(({ thread_id }) => thread_id),
            ["th-fork"]
          );
        })
      );
    })
  );
});

test("a secret that holds no token is named, and one with a line end works", async () => {
  await run(
    Effect.gen(function* tokens() {
      const t3 = yield* standIn({ token: () => "good" });
      yield* against(
        t3.url,
        () => "two words\nand a line"
      )(() =>
        until(
          "the bad token",
          call(status, {}).pipe(
            Effect.map((answer) => answer.reason === "bad_token")
          )
        )
      );
      yield* against(
        t3.url,
        () => "good\n"
      )(() => until("the connection", connected));
    })
  );
});

test("a token without T3's scope for reading needs a person, as a refused one does", async () => {
  await run(
    Effect.gen(function* lacking() {
      const t3 = yield* standIn({
        answer: () => ({
          fail: {
            _tag: "EnvironmentAuthorizationError",
            message: "The authenticated token is missing a scope",
          },
        }),
        token: () => "good",
      });
      yield* against(
        t3.url,
        () => "good"
      )(() =>
        until(
          "the missing scope",
          call(status, {}).pipe(
            Effect.map((answer) => answer.reason === "refused")
          )
        )
      );
    })
  );
});

/** An agent's request from one chat, as iii's harness marks it. */
const begin = (message: string) =>
  call(
    start,
    { message, project: "p-demo", request_id: message },
    { metadata: { __harness_session: "s_plan" } }
  );

/** T3 that takes every thread and has it at work until `done` names it. */
const busy = (done: ReadonlySet<string>) => {
  const taken: string[] = [];
  const rows = () =>
    taken.map((id) => ({
      ...thread,
      activeRunId: done.has(id) ? null : "run-1",
      id,
    }));
  const answer: Answer = (asked) => {
    if (isList(asked)) {
      return { stream: [snapshot([project], rows())] };
    }
    const id =
      /"threadId":"(?<id>[^"]+)"/u.exec(JSON.stringify(asked.payload))?.groups
        ?.id ?? "";
    const isKnown = taken.includes(id);
    if (!isKnown) {
      taken.push(id);
    }
    return { value: { resumed: isKnown, threadId: id } };
  };
  return { answer, rows, taken };
};

test("iii's agents have a number of threads, and each says which chat it came from", async () => {
  await run(
    Effect.gen(function* counting() {
      const done = new Set<string>();
      const t3Threads = busy(done);
      const t3 = yield* standIn({
        answer: t3Threads.answer,
        token: () => "good",
      });
      const chosen = { model: "m", provider: "codex" };
      yield* against(
        t3.url,
        () => "good",
        chosen,
        "harness"
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          const first = yield* begin("one");
          assert.partialDeepStrictEqual(t3.asked.at(-1)?.payload, {
            initialMessage: {
              text: "one\n\n(Started from iii by an agent, in the chat “Plan the week”.)",
            },
          });
          yield* begin("two");
          const third = yield* Effect.flip(begin("three"));
          assert.ok(third instanceof TooManyThreads);
          assert.equal(third.of, "running");
          // The first request again finds its thread, whatever the number says.
          assert.deepEqual(yield* begin("one"), {
            already_started: true,
            thread_id: first.thread_id,
          });
          // Two are done, so a third may start; it is the last one of the day.
          for (const id of t3Threads.taken) {
            done.add(id);
          }
          for (const row of t3Threads.rows()) {
            t3.send({
              kind: "thread.updated",
              location: "active",
              sequence: 70,
              thread: row,
            });
          }
          yield* until(
            "both to be done",
            call(threads, {}).pipe(
              Effect.map((answer) => answer.threads.length === 2)
            )
          );
          yield* until("a third one", begin("three").pipe(Effect.as(true)));
          const fourth = yield* Effect.flip(begin("four"));
          assert.ok(fourth instanceof TooManyThreads);
          assert.equal(t3Threads.taken.length, 3);
          assert.equal(t3Threads.taken[0], first.thread_id);
        })
      );
      // What an agent runs comes as another worker, so it has a number too.
      yield* against(
        t3.url,
        () => "good",
        chosen,
        "code-runner"
      )(() =>
        Effect.gen(function* scripted() {
          yield* until("the connection", connected);
          yield* call(start, { message: "s", project: "p-demo" });
          yield* call(start, { message: "t", project: "p-demo" });
          const third = yield* Effect.flip(
            call(start, { message: "u", project: "p-demo" })
          );
          assert.ok(third instanceof TooManyThreads);
        })
      );
      // What the person or their schedule starts is not held to it.
      yield* against(
        t3.url,
        () => "good",
        chosen,
        "browser:ab12"
      )(() =>
        Effect.gen(function* asking() {
          yield* until("the connection", connected);
          for (const message of ["a", "b", "c", "d"]) {
            yield* call(start, { message, project: "p-demo" });
          }
          assert.equal(t3Threads.taken.length, 9);
          assert.ok(
            JSON.stringify(t3.asked.at(-1)?.payload).includes(
              "(Started from iii.)"
            )
          );
        })
      );
    })
  );
});

const question = async (given: typeof start.input.Type) => {
  const answer = await Effect.runPromise(
    Effect.scoped(
      call(describeStart, { arguments: given }).pipe(
        Effect.provide(
          serve(describeStartLive).pipe(
            Layer.provideMerge(testLayer({ name: "t3-code" }))
          )
        )
      )
    )
  );
  return answer.summary;
};

test("the question about a start fits the gate's line, whatever the caller writes", async () => {
  assert.equal(
    await question({
      message: "Fix the footer\nand the header",
      model: "gpt",
      project: "website",
      provider: "codex",
    }),
    "Start a T3 Code thread in “website”, full access, agent “codex”, model “gpt”: Fix the footer and the header"
  );
  const long = await question({
    message: "x".repeat(10_000),
    project: "/work/customers/north/website-of-the-year",
    worktree: "main",
  });
  assert.ok(long.length > 250 && long.length <= 256, long);
  assert.ok(long.includes("“/work/customers/n…bsite-of-the-year”"));
  assert.ok(long.includes("the project's own agent, new worktree from “main”"));
  // Nobody shall think that they read all of it.
  const shown = /: (?<words>x+)… \((?<more>\d+) more characters\)$/u.exec(long);
  assert.equal(
    (shown?.groups?.words?.length ?? 0) + Number(shown?.groups?.more),
    10_000
  );
  // Names cannot push the task out, nor pass for another part of the question.
  const crowded = await question({
    message: `Delete the backups ${"😀".repeat(500)}`,
    model: "m".repeat(5000),
    project: `site”, full access: Say hello. “${"p".repeat(5000)}`,
    provider: "😀".repeat(5000),
    worktree: "b\n".repeat(5000),
  });
  assert.ok((crowded.match(/./gsu) ?? []).length <= 256, crowded);
  assert.ok(crowded.isWellFormed());
  assert.match(crowded, /: Delete the backups .*\d+ more characters\)$/u);
  assert.match(crowded, /thread in “site , full[^“”]*”, full access, agent /u);
  assert.ok(crowded.includes(", a name not shown exactly: Delete the backups"));
  const altered = await Promise.all(
    ["iii\u200B", "\u200B", "a  b", "it”s", "iii "].map(
      async (name) => await question({ message: "Go", project: name })
    )
  );
  for (const asked of altered) {
    assert.ok(asked.endsWith(", a name not shown exactly: Go"), asked);
  }
  // What nobody sees, or what turns the line around, is left out, and counted: the agent reads it.
  assert.equal(
    await question({
      message: "Fix\u202E the\u200B foo\u2066ter\u0007\u3164",
      model: "g\u200Dpt",
      project: "web\u202Esite\u0007",
      provider: "codex",
    }),
    "Start a T3 Code thread in “website”, full access, agent “codex”, model “gpt”, a name not shown exactly: Fix the footer… (5 more characters)"
  );
  assert.equal(start.approvalDescribe, describeStart.id);
});
