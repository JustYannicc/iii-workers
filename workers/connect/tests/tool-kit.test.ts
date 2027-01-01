// The kit a worker calls tools with (connect/tools), and the run that asks at every step: both must
// fail a worker made here to break the rule that a function may be run again.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Layer, Result, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  asUnit,
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { callTool, request } from "../src/contracts.ts";
import {
  ServiceUnavailable,
  serviceFailures,
  SignInRequired,
} from "../src/service-contract.ts";
import { askedAtEveryStep, toolReply, toolStandIn } from "../src/testing.ts";
import type { ToolReply, ToolSent } from "../src/testing.ts";
import { toolFailures } from "../src/tool-failures.ts";
import { asRun, byRoute, defineTools, Route } from "../src/tool-kit.ts";
import { notes, published } from "./tool-world.ts";

const tools = defineTools(notes, { search: "reads", send: "once" });
const Found = Schema.Struct({ found: Schema.Array(Schema.String) });
const Sent = Schema.Struct({ id: Schema.String });
const searchWith = (given: Record<string, string>) =>
  tools.callTool("search", { arguments: given }, Found);
const search = (query: string) => searchWith({ query });
const send = (id: string) =>
  tools.callTool("send", { arguments: { id } }, Sent);

const spec = (name: string) =>
  defineFunction({
    description: "A function made for the test.",
    error: Schema.Union([...serviceFailures, ...toolFailures]),
    id: `test-worker::${name}`,
    input: Schema.Struct({}),
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
  });

const answer = ({ tool }: ToolSent): ToolReply =>
  tool === "search"
    ? toolReply.answers({ found: ["n1"] })
    : toolReply.answers({ id: "m1" });

type Intercept = NonNullable<
  NonNullable<Parameters<typeof testLayer>[0]>["intercept"]
>;

const worldOf =
  (functions: Layer.Layer<never, never, IIIWorker>) =>
  (
    door: Layer.Layer<never, never, IIIWorker>,
    onEvent: (event: WideEvent) => void = () => {},
    intercept: Intercept = (_call, proceed) => proceed
  ) => ({
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(
          Effect.provide(
            Layer.mergeAll(functions, door).pipe(
              Layer.provideMerge(testLayer({ intercept, onEvent }))
            )
          )
        )
      ),
  });

type Called = ReturnType<typeof tools.callTool>;
type Body = Effect.Effect<
  unknown,
  Effect.Error<Called>,
  Effect.Services<Called>
>;

/** Asks a function with this handler at every step. */
const every = async (body: () => Body, given = answer) => {
  const contract = spec("made");
  const functions = serve(
    implement(contract, () => body().pipe(Effect.as({})))
  );
  return await askedAtEveryStep(
    contract,
    {},
    { answer: given, published, tools, world: worldOf(functions) }
  );
};

/** Runs a function with this handler once, and what the service was sent. */
const once = async (body: () => Body, given = answer) => {
  const contract = spec("made");
  const stand = toolStandIn({ answer: given, published, tools });
  const functions = serve(
    implement(contract, () => body().pipe(Effect.as({})))
  );
  const events: WideEvent[] = [];
  const world = worldOf(functions)(stand.door, (event) => {
    events.push(event);
  });
  const result = await world.run(call(contract, {}));
  return {
    result,
    sent: stand.sent.map(({ tool }) => tool),
    // What the worker's own event says went wrong.
    why: JSON.stringify(events),
  };
};

test("a function that reads, together or not, and then sends once may be asked at any step", async () => {
  assert.equal(
    await every(() =>
      Effect.all([search("a"), search("b")], { concurrency: 2 }).pipe(
        Effect.andThen(send("d1"))
      )
    ),
    3
  );
});

test.each([
  { after: (): Body => search("a"), what: "a read" },
  { after: (): Body => send("d2"), what: "another send" },
])("after a once tool $what is not sent", async ({ after }) => {
  const { sent, why } = await once(() =>
    send("d1").pipe(Effect.andThen(after()))
  );
  assert.match(why, /a once tool went out before it/u);
  assert.deepEqual(sent, ["send"]);
});

test("a once tool never runs beside another call, whichever began", async () => {
  const beside = await once(() =>
    Effect.all([search("a"), send("d1")], { concurrency: 2 })
  );
  assert.match(beside.why, /another call is still under way/u);
  assert.ok(!beside.sent.includes("send"));
  const before = await once(() =>
    Effect.all([send("d1"), search("a")], { concurrency: 2 })
  );
  assert.match(before.why, /a once tool went out before it/u);
  assert.ok(!before.sent.includes("search"));
});

test.each([
  { from: "a broken connection", reply: toolReply.breaks },
  { from: "a 429", reply: toolReply.http(429) },
  { from: "an answer without data", reply: toolReply.result({ content: [] }) },
  { from: "an answer of another shape", reply: toolReply.answers({}) },
  {
    from: "an answer that is too large",
    reply: toolReply.answers({ id: "x".repeat(11_000_000) }),
  },
  {
    from: "a refusal nobody can classify",
    reply: toolReply.fails("nobody can tell"),
  },
])(
  "after a once tool with no clear answer nothing more is sent, whatever the worker catches: $from",
  async ({ reply }) => {
    const { sent, why } = await once(
      () => send("d1").pipe(Effect.ignore, Effect.andThen(send("d1"))),
      () => reply
    );
    assert.match(why, /a once tool went out before it/u);
    assert.deepEqual(sent, ["send"]);
  }
);

test("a once tool that says nothing was done leaves the function free to go on", async () => {
  const { result, sent } = await once(
    () => send("gone").pipe(Effect.ignore, Effect.andThen(send("d1"))),
    ({ arguments: { id } }) =>
      id === "gone" ? toolReply.asks : toolReply.answers({ id: "m1" })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(sent, ["send", "send"]);
});

test("a tool connect does not list yet is a failure that did nothing, and may be called again", async () => {
  let isListed = false;
  const contract = spec("made");
  const { door, sent } = toolStandIn({
    answer,
    isListed: () => isListed,
    published,
    tools,
  });
  const functions = serve(
    implement(contract, () =>
      send("d1").pipe(
        Effect.catchTag("ToolNotListed", () => {
          isListed = true;
          return send("d1");
        }),
        Effect.as({})
      )
    )
  );
  const { run } = worldOf(functions)(door);
  assert.ok(Result.isSuccess(await run(call(contract, {}))));
  assert.equal(sent.length, 1);
  isListed = false;
  const { result } = await once(() => send("d1"));
  assert.ok(Result.isSuccess(result));
});

test("each step of a workflow is a run of its own, held to once like an invocation", async () => {
  const { result, sent } = await once(() =>
    asRun(send("d1")).pipe(Effect.andThen(asRun(search("a"))))
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(sent, ["send", "search"]);
  const twice = await once(() =>
    asRun(send("d1").pipe(Effect.andThen(send("d2"))))
  );
  assert.match(twice.why, /a once tool went out before it/u);
  assert.deepEqual(twice.sent, ["send"]);
});

test("a step of a workflow calls tools outside any invocation, and nothing else does", async () => {
  const { door, sent } = toolStandIn({
    answer,
    published,
    tools,
  });
  // An engine names the calling worker outside an invocation too.
  const engine = door.pipe(
    Layer.provideMerge(testLayer({ caller: { worker: "test-worker" } }))
  );
  const run = async (step: Effect.Effect<unknown, unknown, IIIWorker>) =>
    await Effect.runPromise(step.pipe(Effect.provide(engine)));
  await assert.rejects(run(send("d1").pipe(asUnit("made", {}))), /asRun/u);
  assert.deepEqual(sent, []);
  await run(send("d1").pipe(asRun, asUnit("made", {})));
  assert.equal(sent.length, 1);
});

test("a function that refuses this way for now is held to it", async () => {
  const contract = spec("made");
  const refusing = async (body: () => Body) =>
    await askedAtEveryStep(
      contract,
      {},
      {
        answer,
        published,
        refuses: ({ _tag }) => _tag === "SignInRequired",
        tools,
        world: worldOf(
          serve(implement(contract, () => body().pipe(Effect.as({}))))
        ),
      }
    );
  const refusal = Effect.fail(
    new SignInRequired({
      account: "work",
      reason: "made for the test",
      service: "notes",
      sign_in_url: "https://iii.example.com/connect/start",
    })
  );
  assert.equal(await refusing(() => refusal), 0);
  for (const body of [
    () => send("d1"),
    () => search("a").pipe(Effect.andThen(refusal)),
    () => Effect.void,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one function after the other.
    await assert.rejects(refusing(body), /no longer refuses/u);
  }
  await assert.rejects(
    refusing(() =>
      call(request, {
        method: "GET",
        path: "/drafts/d1",
        service: "notes",
      }).pipe(Effect.ignore, Effect.andThen(refusal))
    ),
    /asks the service's API/u
  );
});

test("the run at every step fails a worker that sends twice, which its kit cannot see in one invocation", async () => {
  // Sent through a function of its own, each an invocation of its own: only the second run shows it.
  const inner = spec("inner");
  const contract = spec("outer");
  const functions = serve(
    implement(inner, () => send("d1").pipe(Effect.as({}))),
    implement(contract, () =>
      call(inner, {}).pipe(
        Effect.catchTag("CallFailed", Effect.die),
        Effect.andThen(search("a")),
        Effect.as({})
      )
    )
  );
  await assert.rejects(
    askedAtEveryStep(
      contract,
      {},
      { answer, published, tools, world: worldOf(functions) }
    ),
    /does a once tool twice when the service asks at step 2/u
  );
});

test("the run at every step fails a worker that asks for something else the second time", async () => {
  let runs = 0;
  await assert.rejects(
    every(() => {
      runs += 1;
      return search(`run ${runs}`);
    }),
    /does not make the call of step 1 again as it was/u
  );
});

test("the run at every step fails a function that calls no tool, or sends one the schemas refuse", async () => {
  await assert.rejects(
    every(() => Effect.void),
    /calls no tool here/u
  );
  await assert.rejects(
    every(() => searchWith({ find: "a" })),
    /arguments \/query: is missing; search: arguments \/find: is no field/u
  );
  await assert.rejects(
    every(() => searchWith({ query: "a", view: "LONG" })),
    /\/view: is none of the values/u
  );
});

const failing = async (body: () => Body) => {
  const { result } = await once(body, () => toolReply.breaks);
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure instanceof ServiceUnavailable);
  return result.failure.may_have_run;
};

test("a read's failure leaves nothing open, a send's says that it may have been done", async () => {
  assert.equal(await failing(() => search("a")), undefined);
  assert.equal(await failing(() => send("d1")), true);
});

const silent = async (
  door: Layer.Layer<never, never, IIIWorker>,
  intercept?: Intercept
) => {
  const contract = spec("made");
  const functions = serve(
    implement(contract, () => send("d1").pipe(Effect.as({})))
  );
  const { run } = worldOf(functions)(door, undefined, intercept);
  const result = await run(call(contract, {}));
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure instanceof ServiceUnavailable);
  const { may_have_run: maybe = false, message, said } = result.failure;
  assert.doesNotMatch(message, /[a-z] Look before|\.\./u);
  return { maybe, said: said?.id };
};
const NOT_ASKED = { maybe: false, said: "kit.connect-not-asked" };
const SILENT = { maybe: true, said: "kit.connect-silent" };

test.each([
  { reply: toolReply.result({ content: [] }), what: "no data" },
  { reply: toolReply.answers({ found: ["words"] }), what: "other data" },
])(
  "an answer with $what: a send may have been done, a read left nothing open",
  async ({ reply }) => {
    const ended = async (body: () => Body) => {
      const { result } = await once(body, () => reply);
      assert.ok(Result.isFailure(result));
      assert.ok(!result.failure.message.includes("words"));
      return result.failure;
    };
    const sent = await ended(() => send("d1"));
    assert.ok(sent instanceof ServiceUnavailable);
    assert.equal(sent.may_have_run, true);
    const read = await ended(() =>
      tools.callTool("search", { arguments: { query: "a" } }, Sent)
    );
    assert.equal(read._tag, "UnexpectedAnswer");
  }
);

test("the run at every step fails a function that keeps a question to itself", async () => {
  await assert.rejects(
    every(() => search("a").pipe(Effect.ignore)),
    /keeps the question of step 1 to itself/u
  );
});

test("the run at every step fails a function that asks the API, a read included", async () => {
  await assert.rejects(
    every(() =>
      call(request, {
        method: "GET",
        path: "/drafts/d1",
        service: "notes",
      }).pipe(Effect.ignore, Effect.andThen(send("d1")))
    ),
    /asks the service's API \(\/drafts\/d1\)/u
  );
});

test("the run at every step fails in a world that serves connect::request itself", async () => {
  const contract = spec("made");
  const functions = serve(
    implement(contract, () => send("d1").pipe(Effect.as({}))),
    implement(request, () =>
      Effect.succeed({ account: "work", body: {}, status: 200 })
    )
  );
  // Whichever of the two is served last is the one that answers.
  const over = (door: Layer.Layer<never, never, IIIWorker>) =>
    worldOf(functions.pipe(Layer.provideMerge(door)))(Layer.empty);
  await assert.rejects(
    askedAtEveryStep(contract, {}, { answer, published, tools, world: over }),
    /serves connect::request itself/u
  );
});

test("a read whose answer is too large leaves nothing open", async () => {
  const { result } = await once(
    () => search("a"),
    () => toolReply.answers({ found: ["x".repeat(11_000_000)] })
  );
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure._tag === "AnswerTooLarge");
  assert.equal(result.failure.may_have_run, undefined);
});

test("a connect without the function sent nothing; one that fell silent may have", async () => {
  assert.deepEqual(await silent(Layer.empty), NOT_ASKED);
  assert.deepEqual(
    await silent(
      serve(implement(callTool, () => Effect.die(new Error("it stopped"))))
    ),
    SILENT
  );
});

test.each([
  ["the call itself", undefined, { maybe: false, said: "kit.request-unfit" }],
  ["one further in", "state::get", SILENT],
] as const)(
  "a call that does not fit what it calls was not sent when it is %s",
  async (_, origin, expected) => {
    const fields = {
      code: "invalid_input",
      functionId: callTool.id,
      message: "it does not fit",
    };
    const unfit = new CallFailed(
      origin === undefined ? fields : { ...fields, origin }
    );
    assert.deepEqual(
      await silent(Layer.empty, (asked, proceed) =>
        asked.functionId === callTool.id ? Effect.fail(unfit) : proceed
      ),
      expected
    );
  }
);

test.each([
  ["connect never began it", callTool.id, NOT_ASKED],
  ["connect passes it on from further in", "elsewhere::gone", SILENT],
] as const)(
  "a call the engine did not start for want of its caller: %s",
  async (_, functionId, expected) => {
    const refused = new CallFailed({
      code: "caller_unanswered",
      functionId,
      message: "the engine did not say who called",
    });
    assert.deepEqual(
      await silent(Layer.empty, (asked, proceed) =>
        asked.functionId === callTool.id ? Effect.fail(refused) : proceed
      ),
      expected
    );
  }
);

test("a worker whose traces keep payloads sends nothing", async () => {
  const { env } = process;
  const before = env.III_DISABLE_TRACE_PAYLOADS;
  onTestFinished(() => {
    env.III_DISABLE_TRACE_PAYLOADS = before;
  });
  env.III_DISABLE_TRACE_PAYLOADS = "0";
  const { sent, why } = await once(() => search("a"));
  assert.match(why, /keeps function payloads in traces/u);
  assert.deepEqual(sent, []);
});

test("the tools marked are the ones the description names", () => {
  assert.throws(() => defineTools(notes, { search: "reads" }), /differ/u);
  assert.throws(
    () => defineTools(notes, { erase: "once", search: "reads", send: "once" }),
    /differ/u
  );
});

test("a function goes one way or the other, the API unless told, and a refusal stays one", async () => {
  const asked: string[] = [];
  const way = byRoute({
    api: () => Effect.sync(() => asked.push("api")),
    tools: () =>
      Effect.sync(() => asked.push("tools")).pipe(
        Effect.andThen(Effect.fail("refused" as const))
      ),
  });
  await Effect.runPromise(way);
  const refused = await Effect.runPromise(
    way.pipe(Effect.provideService(Route, "tools"), Effect.result)
  );
  assert.ok(Result.isFailure(refused));
  assert.deepEqual(asked, ["api", "tools"]);
});

test("connect is told which call only reads, which has to be fresh, and which nobody waits for", async () => {
  const told: unknown[] = [];
  const contract = spec("made");
  const functions = serve(
    implement(contract, () =>
      tools
        .callTool(
          "search",
          { arguments: { query: "a" }, fresh: true },
          Schema.Struct({ found: Schema.Array(Schema.String) })
        )
        .pipe(
          Effect.andThen(asRun(search("b"))),
          Effect.andThen(send("d1")),
          Effect.as({})
        )
    )
  );
  const stand = toolStandIn({ answer, published, tools });
  await worldOf(functions)(stand.door, undefined, (asked, proceed) => {
    if (asked.functionId === callTool.id) {
      told.push(asked.payload);
    }
    return proceed;
  }).run(call(contract, {}));
  assert.deepEqual(told, [
    {
      arguments: { query: "a" },
      fresh: true,
      reads: true,
      service: "notes",
      tool: "search",
    },
    {
      arguments: { query: "b" },
      reads: true,
      service: "notes",
      tool: "search",
      unattended: true,
    },
    { arguments: { id: "d1" }, service: "notes", tool: "send" },
  ]);
});

test("a look that has to be fresh comes before anything is changed", async () => {
  const looks = tools.callTool(
    "search",
    { arguments: { query: "a" }, fresh: true },
    Schema.Struct({ found: Schema.Array(Schema.String) })
  );
  const after = await once(() => send("d1").pipe(Effect.andThen(looks)));
  assert.deepEqual(after.sent, ["send"]);
  const before = await once(() => looks.pipe(Effect.andThen(send("d1"))));
  assert.deepEqual(before.sent, ["search", "send"]);
});

test("a function can ask for one fresh read, even when its reads run together", async () => {
  const read = tools.callTool(
    "search",
    { arguments: { query: "a" }, fresh: true },
    Found
  );
  const again = await once(() => read.pipe(Effect.andThen(read)));
  assert.match(again.why, /only one read/u);
  assert.deepEqual(again.sent, ["search"]);
  const together = await once(() =>
    Effect.all([read, read], { concurrency: 2 })
  );
  assert.match(together.why, /only one read/u);
  assert.ok(together.sent.length <= 1);
});

test("a repeatable change also waits for the fresh read to finish", async () => {
  const repeatable = defineTools(notes, {
    search: "reads",
    send: "repeatable",
  });
  const read = tools.callTool(
    "search",
    { arguments: { query: "a" }, fresh: true },
    Found
  );
  const change = repeatable.callTool("send", { arguments: { id: "d1" } }, Sent);
  const together = await once(() =>
    Effect.all([read, change], { concurrency: 2 })
  );
  assert.match(together.why, /fresh read must finish/u);
  assert.ok(!together.sent.includes("send"));
  const after = await once(() => change.pipe(Effect.andThen(read)));
  assert.deepEqual(after.sent, ["send"]);
  assert.match(after.why, /something was changed/u);
  const marked = await once(() =>
    repeatable.callTool("send", { arguments: { id: "d1" }, fresh: true }, Sent)
  );
  assert.deepEqual(marked.sent, []);
  assert.match(marked.why, /only one read/u);
});
