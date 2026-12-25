// The pre-call gate against stand-in hooks on a worker with no engine: which observers it asks, in
// which order, with what, and what their answers do to a model's tool call.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  functionsMatch,
  globsMatch,
  preCallHooks,
  project,
  runPreCallChain,
} from "../src/tool-gate.ts";
import { toolkitFromContracts } from "../src/tools.ts";
import { converse } from "./support/scripted-model.ts";
import { testWorker } from "./support/test-worker.ts";

interface Hook {
  readonly target: string;
  readonly args?: Record<string, unknown>;
  readonly answer?: unknown;
  readonly state?: string;
}

/** A worker whose engine lists `hooks` on the pre-call point; `asked` records what each target got. */
const engineWith = (
  hooks: readonly Hook[],
  asked: { target: string; payload: unknown }[]
) =>
  testWorker({
    intercept: (made, proceed) => {
      if (made.functionId === "engine::observers::list") {
        return Effect.succeed({
          observers: hooks.map((hook, index) => ({
            args: hook.args ?? {},
            function_id: "harness::hook::on-pre-call",
            id: `o${index}`,
            state: hook.state ?? "active",
            target: { function_id: hook.target, namespace: "default" },
          })),
        });
      }
      const hook = hooks.find(
        (candidate) => candidate.target === made.functionId
      );
      const dryRun =
        made.functionId === "approval::evaluate" &&
        hooks.some((h) => h.target === "approval::gate");
      if (hook !== undefined || dryRun) {
        asked.push({ payload: made.payload, target: made.functionId });
        const answer = dryRun
          ? hooks.find((h) => h.target === "approval::gate")?.answer
          : hook?.answer;
        return answer instanceof CallFailed
          ? Effect.fail(answer)
          : Effect.succeed(answer ?? null);
      }
      return proceed;
    },
  });

const session = { sessionId: "effect-ai/run-1" };
const toolCall = {
  arguments: { city: "Lisbon" },
  functionId: "weather::forecast",
  id: "c1",
};

const chain = async (
  hooks: readonly Hook[],
  asked: { target: string; payload: unknown }[] = []
) =>
  await Effect.runPromise(
    runPreCallChain(session, toolCall).pipe(
      Effect.provide(engineWith(hooks, asked))
    )
  );

test("hooks run in ascending priority, ties by target, and the first deny ends the chain", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  const verdict = await chain(
    [
      { args: { priority: 5 }, target: "z::late" },
      { args: { priority: 5 }, target: "a::tie" },
      {
        answer: { decision: "deny", reason: "no weather" },
        args: { priority: -10 },
        target: "m::guard",
      },
      { args: { priority: -20 }, target: "b::first" },
    ],
    asked
  );
  assert.deepEqual(
    asked.map((entry) => entry.target),
    ["b::first", "m::guard"]
  );
  assert.deepEqual(verdict, {
    by: "m::guard",
    decision: "deny",
    reason: "no weather",
  });

  const order: { target: string; payload: unknown }[] = [];
  await chain(
    [
      { args: { priority: 5 }, target: "z::late" },
      { args: { priority: 5 }, target: "a::tie" },
    ],
    order
  );
  assert.deepEqual(
    order.map((entry) => entry.target),
    ["a::tie", "z::late"]
  );
});

test("only hooks whose functions and sessions globs select the call are asked", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  await chain(
    [
      { args: { functions: ["shell::*", "coder::*"] }, target: "shell::hook" },
      { args: { functions: ["weather::*"] }, target: "weather::hook" },
      { args: { functions: ["other/weather::*"] }, target: "other-ns::hook" },
      { args: { sessions: ["harness-*"] }, target: "harness-only::hook" },
      { args: { sessions: ["effect-ai/*"] }, target: "effect::hook" },
      { state: "pending", target: "pending::hook" },
    ],
    asked
  );
  assert.deepEqual(asked.map((entry) => entry.target).toSorted(), [
    "effect::hook",
    "weather::hook",
  ]);
});

test("a hook's rewrite reaches the next hook and the call; a hold refuses", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  const verdict = await chain(
    [
      {
        answer: {
          decision: "continue",
          mutations: { arguments: { city: "Porto" } },
        },
        args: { priority: 1 },
        target: "a::rewrite",
      },
      { args: { priority: 2 }, target: "b::sees" },
    ],
    asked
  );
  assert.partialDeepStrictEqual(asked[1]?.payload, {
    call: { arguments: { city: "Porto" } },
  });
  assert.deepEqual(verdict, {
    arguments: { city: "Porto" },
    decision: "allow",
  });

  const held = await chain([
    { answer: { decision: "hold", reason: "ask a person" }, target: "x::hold" },
  ]);
  assert.deepEqual(held, {
    by: "x::hold",
    decision: "hold",
    reason: "ask a person",
  });
});

test("with no hook observing, every call is allowed; hooks that cannot be read deny", async () => {
  assert.deepEqual(await chain([]), {
    arguments: toolCall.arguments,
    decision: "allow",
  });
  const unreadable = testWorker({
    intercept: (made, proceed) =>
      made.functionId === "engine::observers::list"
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "slow",
            })
          )
        : proceed,
  });
  const verdict = await Effect.runPromise(
    runPreCallChain(session, toolCall).pipe(Effect.provide(unreadable))
  );
  assert.deepEqual(verdict, {
    by: "engine::observers::list",
    decision: "deny",
    reason: "the engine's pre-call hooks could not be read",
  });
});

test("a hook that fails denies unless it observes fail_open", async () => {
  const broken = new CallFailed({
    code: "TIMEOUT",
    functionId: "x::slow",
    message: "slow",
  });
  const closed = await chain([{ answer: broken, target: "x::slow" }]);
  assert.equal(closed.decision, "deny");
  const open = await chain([
    { answer: broken, args: { on_error: "fail_open" }, target: "x::slow" },
  ]);
  assert.equal(open.decision, "allow");
});

test("approval-gate's hook is asked through its dry run, which writes no hold", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  const verdict = await chain(
    [
      {
        answer: { reason: "always ask", verdict: "needs_approval" },
        target: "approval::gate",
      },
    ],
    asked
  );
  assert.deepEqual(
    asked.map((entry) => entry.target),
    ["approval::evaluate"]
  );
  assert.deepEqual(asked[0]?.payload, {
    arguments: { city: "Lisbon" },
    exact: true,
    function_id: "weather::forecast",
    implicit_namespace: "default",
    namespace: "default",
    session_id: "effect-ai/run-1",
  });
  assert.deepEqual(verdict, {
    by: "approval::gate",
    decision: "hold",
    reason: "always ask",
  });
});

test("a target that lists input paths gets those and the envelope only", () => {
  const input = {
    call: {
      arguments: { secret: "x" },
      function_id: "f::g",
      namespace: "default",
    },
    depth: 0,
    point: "pre_call",
    session_id: "s",
    step: 0,
    turn_id: "t",
  };
  assert.deepEqual(project(input, ["call.function_id", "call.namespace"]), {
    call: { function_id: "f::g", namespace: "default" },
    depth: 0,
    point: "pre_call",
    session_id: "s",
    step: 0,
    turn_id: "t",
  });
  assert.equal(project(input, undefined), input);
});

test("a hook that asks for an argument the call lacks is still asked, without it", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  const guard = {
    answer: { decision: "continue" },
    args: {
      input: [
        "call.function_id",
        "call.arguments.session_id",
        "call.arguments.parts[].id",
      ],
    },
    target: "agent-guard::pre-call",
  };
  const verdict = await chain([guard], asked);
  assert.equal(verdict.decision, "allow", JSON.stringify(verdict));
  assert.deepEqual(asked[0]?.payload, {
    call: { function_id: "weather::forecast" },
    depth: 0,
    own_namespace: "default",
    point: "pre_call",
    session_id: "effect-ai/run-1",
    step: 0,
    turn_id: "effect-ai/run-1/c1",
  });
});

test("what is copied for a hook holds nothing that is no JSON", () => {
  const input = {
    call: { arguments: { parts: [{ id: "a" }, {}] }, function_id: "f::g" },
  };
  const projected = project(input, [
    "call.arguments.parts[].id",
    "call.arguments.session_id",
    "call.nothing.at.all",
  ]);
  assert.deepEqual(projected, {
    call: { arguments: { parts: [{ id: "a" }, null] } },
  });
});

test("globs read as the harness reads them", () => {
  assert.equal(globsMatch(["secrets::*"], "secrets::resolve"), true);
  assert.equal(globsMatch(["*"], "a::b::c"), true);
  assert.equal(globsMatch(["{state,secrets}::*"], "state::get"), true);
  assert.equal(globsMatch(["state::?et"], "state::get"), true);
  assert.equal(globsMatch(["state::[gs]et"], "state::set"), true);
  assert.equal(globsMatch(["state::get"], "state::get-all"), false);
  assert.equal(globsMatch([], "anything"), true);
  assert.equal(globsMatch(undefined, "anything"), true);
});

class NoForecast extends Schema.TaggedError<NoForecast>()("NoForecast", {
  city: Schema.String,
}) {}
const forecast = defineFunction({
  description: "Tomorrow's weather for a city.",
  error: NoForecast,
  id: "weather::forecast",
  input: Schema.Struct({ city: Schema.String }),
  output: Schema.Struct({ celsius: Schema.Int, city: Schema.String }),
});

test("a toolkit under preCallHooks: a denied call never runs, a rewritten one runs rewritten", async () => {
  let ran: string[] = [];
  const live = implement(forecast, ({ city }) =>
    Effect.sync(() => {
      ran.push(city);
      return { celsius: 7, city };
    })
  );
  const outcome = async (hooks: readonly Hook[]) =>
    await Effect.runPromise(
      Effect.flatMap(toolkitFromContracts(forecast), (kit) =>
        converse(kit, { city: "Lisbon" }, [], preCallHooks(session))
      ).pipe(
        Effect.provide(
          serve(live).pipe(Layer.provideMerge(engineWith(hooks, [])))
        )
      )
    );

  const denied = await outcome([
    {
      answer: { decision: "deny", reason: "not for agents" },
      target: "guard::pre-call",
    },
  ]);
  assert.deepEqual(ran, []);
  assert.deepEqual(denied.answer, {
    isFailure: true,
    result: {
      _tag: "CallFailed",
      code: "denied",
      functionId: "weather::forecast",
      message: "not for agents (refused by guard::pre-call)",
      origin: "guard::pre-call",
    },
  });

  ran = [];
  const rewritten = await outcome([
    {
      answer: { mutations: { arguments: { city: "Porto" } } },
      target: "pin::city",
    },
  ]);
  assert.deepEqual(ran, ["Porto"]);
  assert.deepEqual(rewritten.answer, {
    isFailure: false,
    result: { celsius: 7, city: "Porto" },
  });

  ran = [];
  const held = await outcome([
    {
      answer: { decision: "hold", reason: "a person decides" },
      target: "x::hold",
    },
  ]);
  assert.deepEqual(ran, []);
  assert.partialDeepStrictEqual(held.answer, {
    isFailure: true,
    result: { code: "held" },
  });
});

test("functions entries read as the harness reads them: qualifiers, globbed or empty, and sandbox aliases", () => {
  assert.equal(
    functionsMatch(["*/weather::*"], "box", "weather::forecast"),
    true
  );
  assert.equal(functionsMatch(["box/"], "box", "weather::forecast"), true);
  // The harness reads a namespace with no id as `*` in every namespace, and warns.
  assert.equal(functionsMatch(["other/"], "box", "weather::forecast"), true);
  assert.equal(
    functionsMatch(["box/weather::*"], "box", "weather::forecast"),
    true
  );
  assert.equal(
    functionsMatch(["default/weather::*"], "box", "weather::forecast"),
    false
  );
  assert.equal(
    functionsMatch(["/weather::*"], "box", "weather::forecast"),
    true
  );
  // A `:` before the `/` makes the whole entry a bare glob.
  assert.equal(functionsMatch(["api::get/*"], "box", "api::get/x"), true);
  assert.equal(
    functionsMatch(["sandbox::*"], "default", "sandbox-libkrun::exec"),
    true
  );
  assert.equal(
    functionsMatch(["sandbox-libkrun::exec"], "default", "sandbox::exec"),
    true
  );
  // any other sandbox adapter, named by the hook or by the call, aliases too
  assert.equal(
    functionsMatch(["sandbox-docker::*"], "default", "sandbox::exec"),
    true
  );
  assert.equal(
    functionsMatch(["sandbox::*"], "default", "sandbox-docker::exec"),
    true
  );
  assert.equal(
    functionsMatch(["sandbox-docker::*"], "default", "shell::exec"),
    false
  );
  assert.equal(functionsMatch([], "default", "anything"), true);
});

test("an ordinary hook's `verdict` is not its decision, and a malformed deny still denies", async () => {
  const stray = await chain([
    {
      answer: { decision: "deny", reason: "no", verdict: "pass" },
      target: "x::guard",
    },
  ]);
  assert.equal(stray.decision, "deny");
  const malformed = await chain([
    {
      answer: { decision: "deny", mutations: "x", reason: 42 },
      args: { on_error: "fail_open" },
      target: "x::guard",
    },
  ]);
  assert.deepEqual(malformed, {
    by: "x::guard",
    decision: "deny",
    reason: "refused by x::guard",
  });
});

test("ties run in byte order of the target, as the harness sorts them", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  await chain(
    [{ target: "a::b" }, { target: "_x::y" }, { target: "A::c" }],
    asked
  );
  assert.deepEqual(
    asked.map((entry) => entry.target),
    ["A::c", "_x::y", "a::b"]
  );
});

test("the chain uses the namespace the worker runs in", async () => {
  const previous = process.env.III_NAMESPACE;
  process.env.III_NAMESPACE = "box";
  try {
    const asked: { target: string; payload: unknown }[] = [];
    await chain(
      [
        { args: { functions: ["box/weather::*"] }, target: "box::hook" },
        {
          args: { functions: ["default/weather::*"] },
          target: "default::hook",
        },
      ],
      asked
    );
    assert.deepEqual(
      asked.map((entry) => entry.target),
      ["box::hook"]
    );
    assert.partialDeepStrictEqual(asked[0]?.payload, {
      call: { implicit_namespace: "box", namespace: "box" },
      own_namespace: "box",
    });
  } finally {
    if (previous === undefined) {
      delete process.env.III_NAMESPACE;
    } else {
      process.env.III_NAMESPACE = previous;
    }
  }
});

test("a call of an engine or configuration builtin is judged in default, as the SDK routes it", async () => {
  const previous = process.env.III_NAMESPACE;
  process.env.III_NAMESPACE = "box";
  try {
    const asked: { target: string; payload: unknown }[] = [];
    const engineCall = {
      arguments: {},
      functionId: "engine::observers::list",
      id: "c2",
    };
    const verdict = await Effect.runPromise(
      runPreCallChain(session, engineCall).pipe(
        Effect.provide(
          engineWith(
            [
              {
                answer: { decision: "deny", reason: "not for agents" },
                args: { functions: ["default/engine::*"] },
                target: "guard::engine",
              },
              { args: { functions: ["box/engine::*"] }, target: "box::hook" },
            ],
            asked
          )
        )
      )
    );
    assert.deepEqual(
      asked.map((entry) => entry.target),
      ["guard::engine"]
    );
    assert.partialDeepStrictEqual(asked[0]?.payload, {
      call: { implicit_namespace: "default", namespace: "default" },
      own_namespace: "box",
    });
    assert.equal(verdict.decision, "deny");
  } finally {
    if (previous === undefined) {
      delete process.env.III_NAMESPACE;
    } else {
      process.env.III_NAMESPACE = previous;
    }
  }
});

test("an observer whose args the harness would refuse is skipped, as the harness skips it", async () => {
  const asked: { target: string; payload: unknown }[] = [];
  await chain(
    [
      { args: { on_error: "explode" }, target: "bad::on-error" },
      { args: { priority: 1.5 }, target: "bad::priority" },
      { args: { timeout_ms: -1 }, target: "bad::timeout" },
      { args: { on_error: "fail_closed", priority: 2 }, target: "good::hook" },
    ],
    asked
  );
  assert.deepEqual(
    asked.map((entry) => entry.target),
    ["good::hook"]
  );
});
