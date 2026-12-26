// The guard on the test layer: a stand-in `rules::decide` answers, and what it was asked and what
// the guarded function's event says are checked. No engine.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import { RulesNotReady } from "../src/guard.ts";
import {
  CallFailed,
  call,
  decide,
  defineFunction,
  EvlogLogger,
  functionMatches,
  guard,
  GuardVerdict,
  implement,
  serve,
  testLayer,
  viewFiles,
  viewReader,
} from "../src/index.ts";
import type { IIIWorker, TestLayerOptions } from "../src/index.ts";
import { getEntry } from "../src/settings-entry.ts";

const send = defineFunction({
  description: "Sends a note from an account.",
  guard: {
    facts: ({ account }) => ({ account, effect: "write" }),
  },
  id: "test::send",
  input: Schema.Struct({
    account: Schema.String,
    api_key: Schema.optional(Schema.String),
    text: Schema.String,
  }),
  output: Schema.Struct({ sent: Schema.Boolean }),
});

const ping = defineFunction({
  description: "Answers.",
  guard: { unguarded: "A health check: it reads and changes nothing." },
  id: "test::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({ pong: Schema.Boolean }),
});

/** Calls test::send from inside a function: the rules see a function as the caller. */
const relay = defineFunction({
  description: "Sends through test::send.",
  error: CallFailed,
  guard: { unguarded: "Only passes the call on; test::send asks for itself." },
  id: "test::relay",
  input: Schema.Struct({ account: Schema.String }),
  output: Schema.Struct({ sent: Schema.Boolean }),
});

const ran: string[] = [];
const sendLive = implement(send, ({ account }) =>
  Effect.gen(function* sendHandler() {
    const log = yield* EvlogLogger;
    log.set({ note: { account } });
    ran.push(account);
    return { sent: true };
  })
);
const pingLive = implement(ping, () => Effect.succeed({ pong: true }));
const relayLive = implement(relay, ({ account }) =>
  call(send, { account, text: "relayed" })
);

type Answer = typeof decide.output.Type;
type Asked = typeof decide.input.Type;

/** A rules worker that answers `answer` and keeps what it was asked. */
const rulesAnswering = (answer: Answer | "hang", asked: Asked[]) =>
  implement(decide, (question) =>
    Effect.gen(function* decideHandler() {
      asked.push(question);
      if (answer === "hang") {
        return yield* Effect.never;
      }
      return answer;
    })
  );

// The engine serves configuration::get itself, outside any guard; so does this stand-in.
const configurationGet = defineFunction({
  ...getEntry,
  guard: { unguarded: "Stands in for the engine's own configuration worker." },
});
const settingsSaying = (value: unknown) =>
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value }));

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  functions: Layer.Layer<never, never, IIIWorker>,
  guarded = true,
  caller?: TestLayerOptions["caller"]
) => {
  ran.length = 0;
  const events: WideEvent[] = [];
  const onEvent = (event: WideEvent) => {
    events.push(event);
  };
  const policy = guarded ? guard({ timeout: "200 millis" }) : Layer.empty;
  const live = functions.pipe(
    Layer.provide(policy),
    Layer.provideMerge(
      testLayer(caller === undefined ? { onEvent } : { caller, onEvent })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(live))
  );
  return { events, result };
};

const eventOf = (events: WideEvent[], action: string) =>
  events.find((event) => event.action === action);

/** The `guard` fields of an event, as plain fields. */
const guardOf = (event: WideEvent | undefined): Record<string, unknown> => {
  const fields: unknown = event?.guard;
  return typeof fields === "object" && fields !== null
    ? Object.fromEntries(Object.entries(fields))
    : {};
};

const failure = (result: { _tag: string; failure?: unknown }) => {
  assert.equal(result._tag, "Failure");
  assert.ok(result.failure instanceof CallFailed);
  return result.failure;
};

const CONTINUE: Answer = {
  decision: "continue",
  evaluated: ["open-reads:continue"],
  reason: "a read on an open account",
  rule: "open-reads",
  sentence: "Reads continue.",
};

test("without guard() nothing is asked and the function runs, as before", async () => {
  const asked: Asked[] = [];
  const { events, result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, rulesAnswering(CONTINUE, asked)),
    false
  );
  assert.equal(result._tag, "Success");
  assert.equal(asked.length, 0);
  assert.deepEqual(ran, ["a"]);
  assert.deepEqual(guardOf(eventOf(events, "test::send")), {});
});

test("continue: the handler runs, and the event says what the rules answered", async () => {
  const asked: Asked[] = [];
  const { events, result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, rulesAnswering(CONTINUE, asked))
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(ran, ["a"]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.function, "test::send");
  assert.deepEqual(asked[0]?.facts, { account: "a", effect: "write" });
  const event = eventOf(events, "test::send");
  assert.equal(guardOf(event).decision, "continue");
  assert.equal(guardOf(event).rule, "open-reads");
  assert.deepEqual(guardOf(event).evaluated, ["open-reads:continue"]);
  assert.equal(typeof guardOf(event).ms, "number");
});

test("a credential in the input or the metadata never reaches the rules or an event", async () => {
  const asked: Asked[] = [];
  const secret = "sk-live-0123456789";
  const { events } = await run(
    call(
      send,
      { account: "a", api_key: secret, text: "hi" },
      { metadata: { session: "s-1", access_token: secret } }
    ),
    serve(sendLive, rulesAnswering(CONTINUE, asked))
  );
  assert.deepEqual(asked[0]?.input, {
    account: "a",
    api_key: "[REDACTED]",
    text: "hi",
  });
  assert.deepEqual(asked[0]?.metadata, {
    access_token: "[REDACTED]",
    session: "s-1",
  });
  for (const event of events) {
    assert.equal(JSON.stringify(event).includes(secret), false);
  }
});

test("deny: the handler never runs; the caller gets code denied with the rule's sentence", async () => {
  const { events, result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(
      sendLive,
      rulesAnswering(
        {
          decision: "deny",
          evaluated: ["listed:deny"],
          reason: "test::send is on the list",
          rule: "listed",
          sentence: "Nobody may run the functions on the list.",
        },
        []
      )
    )
  );
  const failed = failure(result);
  assert.equal(failed.code, "denied");
  assert.match(failed.message, /Nobody may run the functions on the list\./u);
  assert.match(failed.message, /listed/u);
  assert.deepEqual(ran, []);
  const event = eventOf(events, "test::send");
  assert.equal(event?.failure, "Denied");
  assert.equal(guardOf(event).decision, "deny");
});

test("hold: refused for now, saying a person is needed", async () => {
  const { result } = await run(
    call(send, { account: "b", text: "hi" }),
    serve(
      sendLive,
      rulesAnswering(
        {
          decision: "hold",
          evaluated: ["held-sends:hold"],
          reason: "a write from held account b",
          rule: "held-sends",
          sentence:
            "Anything that writes from a held account waits for a person.",
        },
        []
      )
    )
  );
  const failed = failure(result);
  assert.equal(failed.code, "held");
  assert.match(failed.message, /for a person/u);
  assert.deepEqual(ran, []);
});

test("the rules worker away: a guarded function refuses with rules_unavailable", async () => {
  const { events, result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive)
  );
  const failed = failure(result);
  assert.equal(failed.code, "rules_unavailable");
  assert.deepEqual(ran, []);
  const event = eventOf(events, "test::send");
  assert.equal(event?.failure, "RulesUnavailable");
  assert.equal(guardOf(event).away, "function_not_found");
});

test("the rules worker hangs: the guard stops waiting at its timeout and refuses", async () => {
  const { result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, rulesAnswering("hang", []))
  );
  assert.equal(failure(result).code, "rules_unavailable");
  assert.deepEqual(ran, []);
});

test("the rules worker away: a function listed in runWhenRulesAway runs, and says so", async () => {
  const { events, result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, settingsSaying({ runWhenRulesAway: ["test::*"] }))
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(ran, ["a"]);
  const event = eventOf(events, "test::send");
  assert.equal(guardOf(event).decision, "continue");
  assert.equal(guardOf(event).away, "function_not_found");
});

/**
 * The rules away, and the engine holding settings entries under `entries` only: any other id is
 * `NOT_FOUND`, as the engine answers, unless `failing` names another code for it. The worker runs
 * as `test-worker` with `III_CONFIG_NAME` set to `configName` when given.
 */
const runAway = async (
  entries: ReadonlyMap<string, unknown>,
  configName?: string,
  failing?: { readonly id: string; readonly code: string }
) => {
  ran.length = 0;
  const read: string[] = [];
  const live = serve(sendLive).pipe(
    Layer.provide(guard({ timeout: "200 millis" })),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== getEntry.id) {
            return proceed;
          }
          const { id } = Schema.decodeUnknownSync(getEntry.input)(payload);
          read.push(id);
          if (failing?.id === id) {
            return Effect.fail(
              new CallFailed({ code: failing.code, functionId, message: "no" })
            );
          }
          return entries.has(id)
            ? Effect.succeed({ id, value: entries.get(id) })
            : Effect.fail(
                new CallFailed({ code: "NOT_FOUND", functionId, message: id })
              );
        },
      })
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: configName === undefined ? {} : { III_CONFIG_NAME: configName },
        })
      )
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(send, { account: "a", text: "hi" })).pipe(
      Effect.provide(live)
    )
  );
  return { read, result };
};

const listed = { runWhenRulesAway: ["test::*"] };

test("the rules away under Compose: the guard reads default-rules beside default-test-worker", async () => {
  const { read, result } = await runAway(
    new Map([["default-rules", listed]]),
    "default-test-worker"
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(ran, ["a"]);
  assert.deepEqual(read, ["default-rules"]);
});

test("the rules away without Compose: the guard reads rules", async () => {
  const { read, result } = await runAway(new Map([["rules", listed]]));
  assert.equal(result._tag, "Success");
  assert.deepEqual(read, ["rules"]);
});

test("the rules away under Compose with the rules entry named rules: the guard finds it next", async () => {
  const { read, result } = await runAway(
    new Map([["rules", listed]]),
    "default-test-worker"
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(read, ["default-rules", "rules"]);
});

test("the rules away: a settings read that fails other than NOT_FOUND loosens nothing and tries no other name", async () => {
  const { read, result } = await runAway(
    new Map([["rules", listed]]),
    "default-test-worker",
    { code: "TIMEOUT", id: "default-rules" }
  );
  assert.equal(failure(result).code, "rules_unavailable");
  assert.deepEqual(read, ["default-rules"]);
  assert.deepEqual(ran, []);
});

test("the rules away under Compose: default-rules that lists something else refuses, without reading rules", async () => {
  const { read, result } = await runAway(
    new Map<string, unknown>([
      ["default-rules", { runWhenRulesAway: ["other::*"] }],
      ["rules", listed],
    ]),
    "default-test-worker"
  );
  assert.equal(failure(result).code, "rules_unavailable");
  assert.deepEqual(read, ["default-rules"]);
});

test("the rules away under Compose: default-rules that does not decode loosens nothing, without reading rules", async () => {
  const { read, result } = await runAway(
    new Map<string, unknown>([
      ["default-rules", { runWhenRulesAway: "test::*" }],
      ["rules", listed],
    ]),
    "default-test-worker"
  );
  assert.equal(failure(result).code, "rules_unavailable");
  assert.deepEqual(read, ["default-rules"]);
});

test("the rules away: with no rules entry under either name, nothing loosens", async () => {
  const { read, result } = await runAway(new Map(), "default-test-worker");
  assert.equal(failure(result).code, "rules_unavailable");
  assert.deepEqual(read, ["default-rules", "rules"]);
});

test("the rules worker away: settings that list something else loosen nothing", async () => {
  const { result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, settingsSaying({ runWhenRulesAway: ["other::*"] }))
  );
  assert.equal(failure(result).code, "rules_unavailable");
});

test("an unguarded function runs without asking, and its event gives the reason", async () => {
  const asked: Asked[] = [];
  const { events, result } = await run(
    call(ping, {}),
    serve(pingLive, rulesAnswering(CONTINUE, asked))
  );
  assert.equal(result._tag, "Success");
  assert.equal(asked.length, 0);
  assert.equal(
    guardOf(eventOf(events, "test::ping")).unguarded,
    "A health check: it reads and changes nothing."
  );
});

test("a call from another function names that function as the caller", async () => {
  const asked: Asked[] = [];
  await run(
    call(relay, { account: "a" }),
    serve(relayLive, sendLive, rulesAnswering(CONTINUE, asked))
  );
  assert.equal(asked[0]?.caller.function, "test::relay");
  assert.equal(asked[0]?.caller.worker, "test-worker");
});

/** The caller the rules are asked about for a call by `caller`. */
const askedAs = async (caller: TestLayerOptions["caller"]) => {
  const asked: Asked[] = [];
  await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, rulesAnswering(CONTINUE, asked)),
    true,
    caller
  );
  return asked[0]?.caller;
};

test("the rules get the name of a recognised caller, and no name of another", async () => {
  assert.deepEqual(
    await askedAs({ function: "cron::on-tick", worker: "iii-engine" }),
    { function: "cron::on-tick", worker: "iii-engine" }
  );
  assert.deepEqual(
    await askedAs({
      function: "billing::run",
      recognised: "elsewhere",
      worker: "billing",
    }),
    { function: "billing::run" }
  );
  assert.deepEqual(
    await askedAs({
      function: "shop::page",
      recognised: "console",
      worker: "browser:4d58c11a",
    }),
    { function: "shop::page" }
  );
});

test("while the engine does not say who called, the rules are not asked and the call can be made again", async () => {
  const asked: Asked[] = [];
  const { result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, rulesAnswering(CONTINUE, asked)),
    true,
    { function: "billing::run", recognised: "unanswered", worker: "billing" }
  );
  assert.equal(failure(result).code, "caller_unanswered");
  assert.deepEqual(asked, []);
});

test("facts that throw fail the call as a bug, without quoting the error or the input", async () => {
  const brittle = defineFunction({
    ...send,
    guard: {
      facts: () => {
        throw new Error("Unexpected token in sk-live-SECRET");
      },
    },
    id: "test::brittle",
  });
  const { events, result } = await run(
    call(brittle, { account: "a", text: "hi" }),
    serve(
      implement(brittle, () => Effect.succeed({ sent: true })),
      rulesAnswering(CONTINUE, [])
    )
  );
  const failed = failure(result);
  assert.equal(failed.code, "invocation_failed");
  assert.match(failed.message, /facts for the rules threw Error/u);
  assert.equal(failed.message.includes("sk-live"), false);
  for (const event of events) {
    assert.equal(JSON.stringify(event).includes("sk-live"), false);
  }
});

test("a contract spread into another keeps its guard declaration", async () => {
  const asked: Asked[] = [];
  const copy = defineFunction({ ...send, id: "test::send2" });
  await run(
    call(copy, { account: "home", text: "hi" }),
    serve(
      implement(copy, () => Effect.succeed({ sent: true })),
      rulesAnswering(CONTINUE, asked)
    )
  );
  assert.deepEqual(asked[0]?.facts, { account: "home", effect: "write" });
});

test("credentials the engine's key rule misses are not sent either", async () => {
  const leaky = defineFunction({
    description: "Takes many shapes of credential.",
    id: "test::leaky",
    input: Schema.Struct({
      accessToken: Schema.String,
      header: Schema.String,
      note: Schema.String,
      privateKey: Schema.String,
      pwd: Schema.String,
      sealed: Schema.Redacted(Schema.String),
      url: Schema.String,
    }),
    output: Schema.Struct({ ok: Schema.Boolean }),
  });
  const asked: Asked[] = [];
  await run(
    call(leaky, {
      accessToken: "S1",
      header: "Bearer S2",
      note: "plain words",
      privateKey: "S3",
      pwd: "S4",
      sealed: Redacted.make("S5"),
      url: "https://example.com/hook?token=S6",
    }),
    serve(
      implement(leaky, () => Effect.succeed({ ok: true })),
      rulesAnswering(CONTINUE, asked)
    )
  );
  const seen = JSON.stringify(asked[0]?.input);
  for (const secret of ["S1", "S2", "S3", "S4", "S5", "S6"]) {
    assert.equal(
      seen.includes(secret),
      false,
      `${secret} reached the rules: ${seen}`
    );
  }
  assert.match(seen, /plain words/u);
});

// A decide that answers outside its contract: the guard cannot read it.
const malformedDecide = defineFunction({ ...decide, output: Schema.Unknown });

test("an answer the guard cannot read refuses, even for a function loosened while the rules are away", async () => {
  const { result } = await run(
    call(send, { account: "a", text: "hi" }),
    serve(
      sendLive,
      implement(malformedDecide, () => Effect.succeed({ decision: "deny" })),
      settingsSaying({ runWhenRulesAway: ["test::*"] })
    )
  );
  const failed = failure(result);
  assert.equal(failed.code, "rules_unavailable");
  assert.match(failed.message, /cannot read/u);
  assert.deepEqual(ran, []);
});

test("rules that are not ready yet count as away: a loosened function runs, others refuse", async () => {
  const notReady = implement(decide, () =>
    Effect.fail(new RulesNotReady({ reason: "settings not read yet" }))
  );
  const loosened = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, notReady, settingsSaying({ runWhenRulesAway: ["test::*"] }))
  );
  assert.equal(loosened.result._tag, "Success");
  assert.equal(
    guardOf(eventOf(loosened.events, "test::send")).away,
    "not_ready"
  );
  const refused = await run(
    call(send, { account: "a", text: "hi" }),
    serve(sendLive, notReady, settingsSaying({ runWhenRulesAway: [] }))
  );
  assert.equal(failure(refused.result).code, "rules_unavailable");
});

test("* matches any run of characters, newlines included, and nothing else is a pattern", () => {
  assert.equal(functionMatches(["*"], "a\nb"), true);
  assert.equal(functionMatches(["mail::*"], "mail::send"), true);
  assert.equal(functionMatches(["mail::*"], "mailx::send"), false);
  assert.equal(functionMatches(["mail.send"], "mailXsend"), false);
  assert.equal(functionMatches([""], "mail::send"), false);
});

test("a function cannot be marked unguarded without a reason", () => {
  assert.throws(
    () =>
      defineFunction({
        description: "x",
        guard: { unguarded: "  " },
        id: "test::bare",
        input: Schema.Struct({}),
        output: Schema.Struct({}),
      }),
    /needs the reason/u
  );
});

// Views (README, Views) and the guard live together in serve: a function with a view asks the
// rules like any other, and `<worker>::ui-read`, which hands out the views, does not.
const VIEWS = new URL("fixtures/views/", import.meta.url);
const board = defineFunction({
  description: "Shows a board.",
  guard: { facts: () => ({ effect: "read" }) },
  id: "test::board",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
  readOnly: true,
  view: "board",
});
const shown: string[] = [];
const boardLive = implement(board, ({ text }) =>
  Effect.sync(() => {
    shown.push(text);
    return { text };
  })
);

test("a function with a view asks the rules before its handler, like any other", async () => {
  shown.length = 0;
  const asked: Asked[] = [];
  const denied = await run(
    call(board, { text: "hi" }),
    serve(
      boardLive,
      rulesAnswering({ ...CONTINUE, decision: "deny" }, asked)
    ).pipe(Layer.provide(viewFiles(VIEWS)))
  );
  assert.equal(failure(denied.result).code, "denied");
  assert.deepEqual(shown, []);
  assert.deepEqual(asked[0]?.facts, { effect: "read" });
  const allowed = await run(
    call(board, { text: "hi" }),
    serve(boardLive, rulesAnswering(CONTINUE, [])).pipe(
      Layer.provide(viewFiles(VIEWS))
    )
  );
  assert.equal(allowed.result._tag, "Success");
  assert.deepEqual(shown, ["hi"]);
});

test("ui-read hands out a view without asking the rules, even with them away", async () => {
  const { events, result } = await run(
    call(viewReader("test-worker"), { uri: "ui://test-worker/board.html" }),
    serve(boardLive).pipe(Layer.provide(viewFiles(VIEWS)))
  );
  assert.equal(result._tag, "Success");
  assert.match(
    String(guardOf(eventOf(events, "test-worker::ui-read")).unguarded),
    /view files/u
  );
});

test("a contract that states no facts is read from readOnly; one that says neither counts as a write", async () => {
  const lookup = defineFunction({
    description: "Looks something up.",
    id: "test::lookup",
    input: Schema.Struct({}),
    output: Schema.Struct({ ok: Schema.Boolean }),
    readOnly: true,
  });
  const change = defineFunction({
    description: "Changes something.",
    id: "test::change",
    input: Schema.Struct({}),
    output: Schema.Struct({ ok: Schema.Boolean }),
  });
  const asked: Asked[] = [];
  await run(
    Effect.all([call(lookup, {}), call(change, {})]),
    serve(
      implement(lookup, () => Effect.succeed({ ok: true })),
      implement(change, () => Effect.succeed({ ok: true })),
      rulesAnswering(CONTINUE, asked)
    )
  );
  assert.deepEqual(
    asked.map(({ facts, function: id }) => ({ facts, id })),
    [
      { facts: { effect: "read" }, id: "test::lookup" },
      { facts: { effect: "write" }, id: "test::change" },
    ]
  );
});

/** A function whose handler answers the verdict it sees. */
const verdictOf = defineFunction({
  description: "Answers the guard's verdict its handler sees.",
  id: "test::verdict",
  input: Schema.Struct({}),
  output: Schema.Struct({
    decision: Schema.NullOr(Schema.String),
    rule: Schema.NullOr(Schema.String),
  }),
  readOnly: true,
});
const verdictLive = implement(verdictOf, () =>
  Effect.gen(function* readVerdict() {
    const verdict = yield* GuardVerdict;
    return {
      decision: verdict?.decision ?? null,
      rule: verdict?.rule ?? null,
    };
  })
);

test("the handler sees the guard's verdict: the rule that decided, none for a default, undefined without a guard", async () => {
  const byRule = await run(
    call(verdictOf, {}),
    serve(verdictLive, rulesAnswering(CONTINUE, []))
  );
  assert.ok(byRule.result._tag === "Success");
  assert.deepEqual(byRule.result.success, {
    decision: "continue",
    rule: "open-reads",
  });

  const byDefault = await run(
    call(verdictOf, {}),
    serve(
      verdictLive,
      rulesAnswering(
        { decision: "continue", evaluated: [], reason: "a default" },
        []
      )
    )
  );
  assert.ok(byDefault.result._tag === "Success");
  assert.deepEqual(byDefault.result.success, {
    decision: "continue",
    rule: null,
  });

  const away = await run(
    call(verdictOf, {}),
    serve(verdictLive, settingsSaying({ runWhenRulesAway: ["test::*"] }))
  );
  assert.ok(away.result._tag === "Success");
  assert.deepEqual(away.result.success, { decision: "continue", rule: null });

  const unguarded = await run(
    call(verdictOf, {}),
    serve(verdictLive, rulesAnswering(CONTINUE, [])),
    false
  );
  assert.ok(unguarded.result._tag === "Success");
  assert.deepEqual(unguarded.result.success, { decision: null, rule: null });
});

test("a verdict does not reach a function its handler calls: the callee sees its own", async () => {
  const relayVerdict = defineFunction({
    description: "Calls test::verdict and answers what it saw.",
    error: CallFailed,
    guard: { unguarded: "Only passes the call on." },
    id: "test::relay-verdict",
    input: Schema.Struct({}),
    output: verdictOf.output,
  });
  const { result } = await run(
    call(relayVerdict, {}),
    serve(
      verdictLive,
      implement(relayVerdict, () =>
        Effect.provideService(call(verdictOf, {}), GuardVerdict, {
          decision: "continue",
          rule: "forged",
        })
      ),
      rulesAnswering(
        { decision: "continue", evaluated: [], reason: "a default" },
        []
      )
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { decision: "continue", rule: null });
});
