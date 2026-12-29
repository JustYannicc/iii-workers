// The rules: each rule's examples are its tests, and rules::decide combines the answers on a test
// worker as it does on the engine (each rule a function of the same worker).
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  decide,
  defineFunction,
  implement,
  RulesNotReady,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { checkLive } from "../src/check.ts";
import { check, list } from "../src/contracts.ts";
import { conversations } from "../src/conversations.ts";
import { countsKept } from "../src/counts.ts";
import { decideLive, listLive, rulesLive } from "../src/decide.ts";
import { kindOf, RULES } from "../src/evaluate.ts";
import { functionInfo, readOnlyMarks } from "../src/marks.ts";
import type { CallerKind, Looked } from "../src/rule.ts";
import {
  heldAccountWrites,
  madeUpAddresses,
  neverRun,
  outsideDocuments,
  playsFromOwnStorage,
  readsGoAhead,
} from "../src/rules/index.ts";
import { DEFAULT_CALLER_KINDS, settings } from "../src/settings.ts";
import type { RulesSettings } from "../src/settings.ts";

/** The settings as a fresh worker has them: every default. */
const DEFAULTS: RulesSettings = Schema.decodeUnknownSync(
  Schema.toCodecJson(settings.schema)
)({});

/** The defaults with some settings changed: `rules` merges per rule. */
const withSettings = (
  changes: Partial<Omit<RulesSettings, "rules">> & {
    readonly rules?: Partial<{
      [K in keyof RulesSettings["rules"]]: Partial<RulesSettings["rules"][K]>;
    }>;
  }
): RulesSettings => ({
  ...DEFAULTS,
  ...changes,
  rules: {
    "held-account-writes": {
      ...DEFAULTS.rules["held-account-writes"],
      ...changes.rules?.["held-account-writes"],
    },
    "made-up-addresses": {
      ...DEFAULTS.rules["made-up-addresses"],
      ...changes.rules?.["made-up-addresses"],
    },
    "never-run": {
      ...DEFAULTS.rules["never-run"],
      ...changes.rules?.["never-run"],
    },
    "outside-documents": {
      ...DEFAULTS.rules["outside-documents"],
      ...changes.rules?.["outside-documents"],
    },
    "plays-from-own-storage": {
      ...DEFAULTS.rules["plays-from-own-storage"],
      ...changes.rules?.["plays-from-own-storage"],
    },
    "reads-go-ahead": {
      ...DEFAULTS.rules["reads-go-ahead"],
      ...changes.rules?.["reads-go-ahead"],
    },
  },
});

test("nothing personal has a default: the lists start empty", () => {
  assert.deepEqual(DEFAULTS.rules["never-run"].functions, []);
  assert.deepEqual(DEFAULTS.rules["held-account-writes"].heldAccounts, []);
  assert.deepEqual(DEFAULTS.rules["held-account-writes"].openAccounts, []);
  assert.deepEqual(DEFAULTS.rules["plays-from-own-storage"].players, []);
  assert.deepEqual(DEFAULTS.rules["plays-from-own-storage"].buckets, []);
  assert.equal(DEFAULTS.mode, "on");
  assert.deepEqual(DEFAULTS.runWhenRulesAway, []);
});

// Each example, read as a person reads it, is one test of its rule.
const examples = [
  ...neverRun.examples.map((example) => ({ example, id: neverRun.id })),
  ...heldAccountWrites.examples.map((example) => ({
    example,
    id: heldAccountWrites.id,
  })),
  ...readsGoAhead.examples.map((example) => ({ example, id: readsGoAhead.id })),
  ...playsFromOwnStorage.examples.map((example) => ({
    example,
    id: playsFromOwnStorage.id,
  })),
  ...madeUpAddresses.examples.map((example) => ({
    example,
    id: madeUpAddresses.id,
  })),
  ...outsideDocuments.examples.map((example) => ({
    example,
    id: outsideDocuments.id,
  })),
];
/** What an example says was looked up, as rules::check hands it to a rule. */
const lookedOf = ({ address, document }: Looked): Looked => {
  if (address !== undefined) {
    return { address };
  }
  return document === undefined ? {} : { document };
};
for (const { example, id } of examples) {
  test(`${id}: ${example.says}`, () => {
    const rule = RULES.find((each) => each.id === id);
    assert.ok(rule);
    const all = withSettings({ rules: { [id]: example.settings ?? {} } });
    const answer = rule.answer(
      {
        caller: { kind: example.call.kind, worker: "example" },
        facts: {
          ...(example.call.effect === undefined
            ? {}
            : { effect: example.call.effect }),
          ...(example.call.account === undefined
            ? {}
            : { account: example.call.account }),
        },
        function: example.call.function,
        input: example.call.input ?? {},
        looked: lookedOf(example.call),
      },
      all
    );
    assert.equal(answer.answer, example.expect, answer.reason);
  });
}

test("every rule has a sentence and at least one example of each answer it can give", () => {
  for (const rule of [
    neverRun,
    heldAccountWrites,
    readsGoAhead,
    playsFromOwnStorage,
    madeUpAddresses,
    outsideDocuments,
  ]) {
    assert.ok(rule.sentence.endsWith("."));
    assert.ok(rule.examples.length >= 2);
  }
});

test("caller names become kinds by the first matching line", () => {
  const kinds = DEFAULTS.callerKinds;
  const of = (worker: string | undefined, fn?: string): CallerKind =>
    kindOf(
      {
        caller: {
          ...(worker === undefined ? {} : { worker }),
          ...(fn === undefined ? {} : { function: fn }),
        },
      },
      kinds
    );
  assert.equal(of("harness"), "agent");
  assert.equal(of("mcp-server"), "agent");
  // A call mcp-apps forwards for an MCP host is an agent's, not another of our workers'.
  assert.equal(of("mcp-apps", "mcp-apps::mcp"), "agent");
  assert.equal(of("any-name", "mcp-apps::mcp"), "agent");
  assert.equal(of("http"), "web");
  assert.equal(of("queue"), "schedule");
  assert.equal(of("iii-engine", "cron::on-tick"), "schedule");
  assert.equal(of("iii-engine", "configuration::on-updated"), "unknown");
  // Plain worker names fit no line: such a caller is unknown, which goes ahead by default.
  assert.equal(of("reader"), "unknown");
  assert.equal(of("iii-workers-call-123"), "program");
  assert.equal(of("someone-else"), "unknown");
  assert.equal(of(undefined), "unidentified");
  assert.equal(DEFAULT_CALLER_KINDS.length, kinds.length);
});

// rules::decide on a test worker, each rule served as its own function as on the engine.
const ask = async (
  question: typeof decide.input.Type,
  current: RulesSettings = DEFAULTS
) => {
  const events: WideEvent[] = [];
  const live = serve(decideLive, listLive, ...rulesLive).pipe(
    Layer.provide(settings.of(current)),
    Layer.provideMerge(
      testLayer({
        name: "rules",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const decided = await Effect.runPromise(
    call(decide, question).pipe(Effect.provide(live))
  );
  return { decided, events };
};

const question = (
  fn: string,
  worker: string | undefined,
  facts: typeof decide.input.Type.facts = {}
): typeof decide.input.Type => ({
  caller: worker === undefined ? {} : { worker },
  facts,
  function: fn,
  input: { body: "hello" },
});

const configured = withSettings({
  rules: {
    "held-account-writes": {
      functions: ["mail::*"],
      heldAccounts: ["home"],
      openAccounts: ["work"],
    },
    "never-run": { functions: ["mail::purge", "mail::send"] },
  },
});

test("a deny beats a hold, whatever the order: one deny stops it", async () => {
  const { decided } = await ask(
    question("mail::send", "mcp-server", { account: "home", effect: "write" }),
    configured
  );
  assert.equal(decided.decision, "deny");
  assert.equal(decided.rule, "never-run");
  assert.equal(decided.sentence, neverRun.sentence);
  assert.deepEqual([...decided.evaluated].toSorted(), [
    "held-account-writes:hold",
    "never-run:deny",
    "reads-go-ahead:skip",
  ]);
});

test("a hold beats a continue; the reason names the account, not the input", async () => {
  const { decided, events } = await ask(
    question("mail::write", "iii-workers-call-1", {
      account: "home",
      effect: "write",
    }),
    configured
  );
  assert.equal(decided.decision, "hold");
  assert.equal(decided.rule, "held-account-writes");
  assert.ok(decided.reason.includes("home, a held account"), decided.reason);
  for (const event of events) {
    assert.equal(
      JSON.stringify(event).includes("hello"),
      false,
      "the input is on no event"
    );
  }
});

test("an agent's reads go ahead; with reads-go-ahead off, only the open account's do, and another falls to the agent default, hold", async () => {
  const open = await ask(
    question("mail::read", "mcp-server", { account: "work", effect: "read" }),
    configured
  );
  assert.equal(open.decided.decision, "continue");
  const anyRead = await ask(
    question("mail::read", "mcp-server", { account: "home", effect: "read" }),
    configured
  );
  assert.equal(anyRead.decided.decision, "continue");
  assert.equal(anyRead.decided.rule, "reads-go-ahead");
  const readsAsked = withSettings({
    rules: {
      ...configured.rules,
      "reads-go-ahead": { mode: "off" },
    },
  });
  const other = await ask(
    question("mail::read", "mcp-server", { account: "home", effect: "read" }),
    readsAsked
  );
  assert.equal(other.decided.decision, "hold");
  assert.equal(other.decided.rule, undefined);
  assert.match(other.decided.reason, /no rule answers this call/u);
  assert.match(other.decided.reason, /whenNoRuleApplies\.agent/u);
});

const fallbackFor = async (worker: string | undefined) => {
  const { decided } = await ask(question("notes::write", worker));
  return decided;
};

test("defaults: an agent outside the gate and an unknown caller are held, other callers continue, a nameless caller is told to try again", async () => {
  const [agent, stranger, reader, web, nameless] = await Promise.all(
    ["mcp-server", "stranger", "reader", "http", undefined].map(fallbackFor)
  );
  assert.equal(agent?.decision, "hold");
  assert.equal(stranger?.decision, "hold");
  // A plain worker name no callerKinds line names is unknown, held like any stranger.
  assert.equal(reader?.decision, "hold");
  assert.equal(web?.decision, "continue");
  assert.ok(nameless);
  assert.equal(nameless.decision, "deny");
  assert.match(nameless.reason, /try again/u);
});

test("a rule in watch only is asked and recorded, and changes nothing", async () => {
  const watching = withSettings({
    rules: { "never-run": { functions: ["mail::purge"], mode: "watch" } },
  });
  const { decided } = await ask(question("mail::purge", "http"), watching);
  assert.equal(decided.decision, "continue");
  assert.ok(decided.evaluated.includes("never-run:deny (watch only)"));
});

test("a rule switched off is not asked", async () => {
  const off = withSettings({
    rules: { "never-run": { functions: ["mail::purge"], mode: "off" } },
  });
  const { decided } = await ask(question("mail::purge", "http"), off);
  assert.equal(decided.decision, "continue");
  assert.equal(
    decided.evaluated.some((each) => each.startsWith("never-run")),
    false
  );
});

test("the rules in watch: everything continues, and the reason says what would have happened", async () => {
  const { decided } = await ask(question("mail::purge", "http"), {
    ...configured,
    mode: "watch",
  });
  assert.equal(decided.decision, "continue");
  assert.match(decided.reason, /would have answered deny/u);
});

test("the rules off: everything continues and no rule is asked", async () => {
  const { decided } = await ask(question("mail::purge", "http"), {
    ...configured,
    mode: "off",
  });
  assert.equal(decided.decision, "continue");
  assert.deepEqual(decided.evaluated, []);
});

test("each rule answers as its own function, and its event names it", async () => {
  const { events } = await ask(question("mail::purge", "reader"), configured);
  const ruleEvent = events.find((event) => event.action === "rules::never-run");
  assert.ok(ruleEvent);
  const decideEvent = events.find((event) => event.action === "rules::decide");
  assert.equal(decideEvent?.traceId, ruleEvent.traceId);
});

test("rules::list gives each rule's sentence and whether it is on", async () => {
  const live = serve(listLive).pipe(
    Layer.provide(settings.of(configured)),
    Layer.provideMerge(testLayer())
  );
  const listed = await Effect.runPromise(
    call(list, {}).pipe(Effect.provide(live))
  );
  assert.deepEqual(
    listed.rules.map(({ id, mode, sentence }) => ({ id, mode, sentence })),
    [
      { id: "never-run", mode: "on", sentence: neverRun.sentence },
      {
        id: "held-account-writes",
        mode: "on",
        sentence: heldAccountWrites.sentence,
      },
      { id: "reads-go-ahead", mode: "on", sentence: readsGoAhead.sentence },
      {
        id: "plays-from-own-storage",
        mode: "on",
        sentence: playsFromOwnStorage.sentence,
      },
      {
        id: "made-up-addresses",
        mode: "on",
        sentence: madeUpAddresses.sentence,
      },
      {
        id: "outside-documents",
        mode: "on",
        sentence: outsideDocuments.sentence,
      },
    ]
  );
  assert.equal(listed.whenNoRuleApplies.agent, "hold");
  // A person checks the rule against its examples, so the list carries them.
  assert.deepEqual(listed.rules[1]?.examples[1], {
    answer: "hold",
    says: "An agent sending from the home account is stopped for a person.",
  });
});

test("before its stored settings are read, rules::decide refuses to answer, so the guard counts the rules as away", async () => {
  // The real settings layer, with no configuration worker to read from.
  const live = serve(decideLive, ...rulesLive).pipe(
    Layer.provide(settings.layer),
    Layer.provideMerge(testLayer({ name: "rules" }))
  );
  const answer = await Effect.runPromise(
    Effect.result(call(decide, question("mail::purge", "reader"))).pipe(
      Effect.provide(live)
    )
  );
  assert.ok(
    answer._tag === "Failure" && answer.failure instanceof RulesNotReady
  );
});

test("a rule that fails to answer refuses the call, without quoting its sentence", async () => {
  const live = serve(decideLive, listLive, ...rulesLive).pipe(
    Layer.provide(settings.of(configured)),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) =>
          sent.functionId === "rules::held-account-writes"
            ? Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: sent.functionId,
                  message: "slow",
                })
              )
            : proceed,
        name: "rules",
      })
    )
  );
  const decided = await Effect.runPromise(
    call(
      decide,
      question("mail::read", "reader", {
        account: "work",
        effect: "read",
      })
    ).pipe(Effect.provide(live))
  );
  assert.equal(decided.decision, "deny");
  assert.equal(decided.rule, "held-account-writes");
  assert.equal(decided.sentence, undefined);
  assert.match(decided.reason, /could not answer \(TIMEOUT\)/u);
});

const fromHarness = (
  fn: string,
  facts: typeof decide.input.Type.facts,
  callerFunction = "harness::function::call"
): typeof decide.input.Type => ({
  caller: { function: callerFunction, worker: "harness" },
  facts,
  function: fn,
  input: {},
});

test("a call the gate decided: what a rule would hold goes ahead, what a rule refuses stays refused", async () => {
  // The gate asked a person about this write before the call was made.
  const held = await ask(
    fromHarness("mail::write", { account: "home", effect: "write" }),
    configured
  );
  assert.equal(held.decided.decision, "continue");
  assert.match(held.decided.reason, /approval-gate decided/u);
  assert.match(held.decided.reason, /would say hold/u);
  // never-run holds for every caller, the gate's included.
  const purge = await ask(
    fromHarness("mail::purge", { effect: "write" }),
    configured
  );
  assert.equal(purge.decided.decision, "deny");
  assert.equal(purge.decided.rule, "never-run");
});

test("a program named harness calling from elsewhere is not taken for the gate's call", async () => {
  const { decided } = await ask(
    fromHarness(
      "mail::write",
      { account: "home", effect: "write" },
      "probe::anything"
    ),
    configured
  );
  assert.equal(decided.decision, "hold");
  assert.equal(decided.rule, "held-account-writes");
});

// rules::check, as approval-gate asks it: the function's read-only mark comes from the engine.
const engineSays = (readOnly: readonly string[]) =>
  implement(
    defineFunction({
      ...functionInfo,
      guard: { unguarded: "A stand-in for the engine." },
    }),
    ({ function_id }) =>
      Effect.succeed({
        metadata: readOnly.includes(function_id) ? { read_only: true } : null,
      })
  );

const gateAsks = async (
  asked: typeof check.input.Type,
  readOnly: readonly string[] = [],
  current: RulesSettings = configured
) => {
  const live = serve(checkLive, ...rulesLive, engineSays(readOnly)).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of(current),
        readOnlyMarks,
        conversations,
        countsKept
      )
    ),
    Layer.provideMerge(testLayer({ name: "rules" }))
  );
  return await Effect.runPromise(
    Effect.result(call(check, asked)).pipe(Effect.provide(live))
  );
};

const agentCall = (
  fn: string,
  args: Schema.Json = {}
): typeof check.input.Type => ({ args, function_id: fn, session_id: "s-1" });

test("rules::check: a function the engine lists as read-only is allowed; a never-run one is denied with its rule", async () => {
  const read = await gateAsks(agentCall("notes::read", { id: "x" }), [
    "notes::read",
  ]);
  assert.ok(read._tag === "Success");
  assert.equal(read.success.decision, "allow");
  assert.equal(read.success.rule_id, "reads-go-ahead");
  const purge = await gateAsks(agentCall("mail::purge"), ["mail::purge"]);
  assert.ok(purge._tag === "Success");
  assert.equal(purge.success.decision, "deny");
  assert.equal(purge.success.rule_id, "never-run");
});

test("rules::check: a write from a held account needs approval; an unmarked function counts as a write", async () => {
  const send = await gateAsks(agentCall("mail::write", { account: "home" }));
  assert.ok(send._tag === "Success");
  assert.equal(send.success.decision, "needs_approval");
  assert.equal(send.success.rule_id, "held-account-writes");
  // Unmarked and on no list: no rule answers, and an agent's default is to ask a person.
  const other = await gateAsks(agentCall("notes::write", { text: "x" }));
  assert.ok(other._tag === "Success");
  assert.equal(other.success.decision, "needs_approval");
  assert.equal(other.success.rule_id, undefined);
});

test("rules::check before the settings are read fails, so the gate denies", async () => {
  const live = serve(checkLive, ...rulesLive, engineSays([])).pipe(
    Layer.provide(
      Layer.mergeAll(settings.layer, readOnlyMarks, conversations, countsKept)
    ),
    Layer.provideMerge(testLayer({ name: "rules" }))
  );
  const answer = await Effect.runPromise(
    Effect.result(call(check, agentCall("reader::read"))).pipe(
      Effect.provide(live)
    )
  );
  assert.ok(
    answer._tag === "Failure" && answer.failure instanceof RulesNotReady
  );
});

test("rules::check in watch or off asks the person, as the gate does with no policy", async () => {
  for (const mode of ["watch", "off"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- two modes, one after another.
    const purge = await gateAsks(agentCall("mail::purge"), [], {
      ...configured,
      mode,
    });
    assert.ok(purge._tag === "Success");
    assert.equal(purge.success.decision, "needs_approval", mode);
  }
});

// plays-from-own-storage: home plays a stored file only on this rule's continue, so the decision
// must name the rule exactly when the rule let it through, and never otherwise.
const PLAY = "smart-home::media::play-from-storage";
const playing = withSettings({
  rules: {
    "plays-from-own-storage": {
      buckets: ["briefings"],
      players: ["ha:media_player.kitchen"],
    },
  },
});
const playQuestion = (
  caller: typeof decide.input.Type.caller,
  bucket = "briefings"
): typeof decide.input.Type => ({
  caller,
  facts: { effect: "write" },
  function: PLAY,
  input: {
    bucket,
    key: "secret-stored-key-zq",
    players: ["ha:media_player.kitchen"],
  },
});

test("plays-from-own-storage: a timer's listed call continues, naming the rule; the key is on no event", async () => {
  const { decided, events } = await ask(
    playQuestion({ worker: "cron" }),
    playing
  );
  assert.equal(decided.decision, "continue");
  assert.equal(decided.rule, "plays-from-own-storage");
  for (const event of events) {
    assert.doesNotMatch(
      JSON.stringify(event),
      /secret-stored-key-zq|briefings|media_player\.kitchen/u
    );
  }
});

test("plays-from-own-storage: the agent harness's listed call keeps the rule's continue; an unlisted one stays refused", async () => {
  const harness = { function: "harness::function::call", worker: "harness" };
  const listed = await ask(playQuestion(harness), playing);
  assert.equal(listed.decided.decision, "continue");
  assert.equal(listed.decided.rule, "plays-from-own-storage");
  // A deny, not a hold: decidedByGate lifts a hold, never a deny.
  const other = await ask(playQuestion(harness, "documents"), playing);
  assert.equal(other.decided.decision, "deny");
  assert.equal(other.decided.rule, "plays-from-own-storage");
  assert.match(other.decided.reason, /buckets/u);
  assert.doesNotMatch(
    JSON.stringify(other.events),
    /secret-stored-key-zq|documents|media_player\.kitchen/u
  );
});

test("plays-from-own-storage in the rules' watch: a deny becomes a continue that names no rule", async () => {
  const { decided } = await ask(playQuestion({ worker: "cron" }, "documents"), {
    ...playing,
    mode: "watch",
  });
  assert.equal(decided.decision, "continue");
  assert.equal(decided.rule, undefined);
  assert.match(decided.reason, /by the rule plays-from-own-storage/u);
});

test("plays-from-own-storage answers for its one function only, whatever its functions setting says", () => {
  const rule = RULES.find((each) => each.id === "plays-from-own-storage");
  assert.ok(rule);
  const widened = withSettings({
    rules: {
      "plays-from-own-storage": {
        buckets: ["briefings"],
        functions: ["*"],
        players: ["ha:media_player.kitchen"],
      },
    },
  });
  const answer = rule.answer(
    {
      caller: { kind: "agent", worker: "example" },
      facts: { effect: "write" },
      function: "smart-home::media::play",
      input: { bucket: "briefings", players: ["ha:media_player.kitchen"] },
    },
    widened
  );
  assert.equal(answer.answer, "skip");
});
