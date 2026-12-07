// The rules: each rule's examples are its tests, and rules::decide combines the answers on a test
// worker as it does on the engine (each rule a function of the same worker).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  decide,
  RulesNotReady,
  serve,
  testLayer,
} from "iii-effect";

import { list } from "../src/contracts.ts";
import {
  decideLive,
  kindOf,
  listLive,
  RULES,
  rulesLive,
} from "../src/decide.ts";
import type { CallerKind } from "../src/rule.ts";
import { heldAccountWrites, neverRun } from "../src/rules/index.ts";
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
    "never-run": {
      ...DEFAULTS.rules["never-run"],
      ...changes.rules?.["never-run"],
    },
  },
});

await test("nothing personal has a default: both rules start with empty lists", () => {
  assert.deepEqual(DEFAULTS.rules["never-run"].functions, []);
  assert.deepEqual(DEFAULTS.rules["held-account-writes"].heldAccounts, []);
  assert.deepEqual(DEFAULTS.rules["held-account-writes"].openAccounts, []);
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
];
for (const { example, id } of examples) {
  // oxlint-disable-next-line no-await-in-loop -- one test per example, run one after another.
  await test(`${id}: ${example.says}`, () => {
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
        input: {},
      },
      all
    );
    assert.equal(answer.answer, example.expect, answer.reason);
  });
}

await test("every rule has a sentence and at least one example of each answer it can give", () => {
  for (const rule of [neverRun, heldAccountWrites]) {
    assert.ok(rule.sentence.endsWith("."));
    assert.ok(rule.examples.length >= 2);
  }
});

await test("caller names become kinds by the first matching line", () => {
  const kinds = DEFAULTS.callerKinds;
  const of = (worker: string | undefined, fn?: string): CallerKind =>
    kindOf(
      {
        ...(worker === undefined ? {} : { worker }),
        ...(fn === undefined ? {} : { function: fn }),
      },
      kinds
    );
  assert.equal(of("harness"), "agent");
  assert.equal(of("mcp-server"), "agent");
  // A call the door forwards for an MCP host is an agent's, not another of our workers'.
  assert.equal(of("signalbox-door", "door::mcp"), "agent");
  assert.equal(of("door", "door::mcp"), "agent");
  assert.equal(of("http"), "web");
  assert.equal(of("queue"), "schedule");
  assert.equal(of("iii-engine", "cron::on-tick"), "schedule");
  assert.equal(of("iii-engine", "configuration::on-updated"), "unknown");
  assert.equal(of("signalbox-reader"), "worker");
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
        name: "signalbox-rules",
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

await test("a deny beats a hold, whatever the order: one deny stops it", async () => {
  const { decided } = await ask(
    question("mail::send", "harness", { account: "home", effect: "write" }),
    configured
  );
  assert.equal(decided.decision, "deny");
  assert.equal(decided.rule, "never-run");
  assert.equal(decided.sentence, neverRun.sentence);
  assert.deepEqual([...decided.evaluated].toSorted(), [
    "held-account-writes:hold",
    "never-run:deny",
  ]);
});

await test("a hold beats a continue; the reason names the account, not the input", async () => {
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

await test("an agent reading an open account continues; reading another falls to the agent fallback, hold", async () => {
  const open = await ask(
    question("mail::read", "harness", { account: "work", effect: "read" }),
    configured
  );
  assert.equal(open.decided.decision, "continue");
  const other = await ask(
    question("mail::read", "harness", { account: "home", effect: "read" }),
    configured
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

await test("fallbacks: agents and unknown workers are held, the rest continue, a nameless caller is told to try again", async () => {
  const [agent, stranger, reader, web, nameless] = await Promise.all(
    ["harness", "stranger", "signalbox-reader", "http", undefined].map(
      fallbackFor
    )
  );
  assert.equal(agent?.decision, "hold");
  assert.equal(stranger?.decision, "hold");
  assert.equal(reader?.decision, "continue");
  assert.equal(web?.decision, "continue");
  assert.ok(nameless);
  assert.equal(nameless.decision, "deny");
  assert.match(nameless.reason, /try again/u);
});

await test("a rule in watch only is asked and recorded, and changes nothing", async () => {
  const watching = withSettings({
    rules: { "never-run": { functions: ["mail::purge"], mode: "watch" } },
  });
  const { decided } = await ask(
    question("mail::purge", "signalbox-reader"),
    watching
  );
  assert.equal(decided.decision, "continue");
  assert.ok(decided.evaluated.includes("never-run:deny (watch only)"));
});

await test("a rule switched off is not asked", async () => {
  const off = withSettings({
    rules: { "never-run": { functions: ["mail::purge"], mode: "off" } },
  });
  const { decided } = await ask(
    question("mail::purge", "signalbox-reader"),
    off
  );
  assert.equal(decided.decision, "continue");
  assert.equal(
    decided.evaluated.some((each) => each.startsWith("never-run")),
    false
  );
});

await test("the rules in watch: everything continues, and the reason says what would have happened", async () => {
  const { decided } = await ask(question("mail::purge", "signalbox-reader"), {
    ...configured,
    mode: "watch",
  });
  assert.equal(decided.decision, "continue");
  assert.match(decided.reason, /would have answered deny/u);
});

await test("the rules off: everything continues and no rule is asked", async () => {
  const { decided } = await ask(question("mail::purge", "signalbox-reader"), {
    ...configured,
    mode: "off",
  });
  assert.equal(decided.decision, "continue");
  assert.deepEqual(decided.evaluated, []);
});

await test("each rule answers as its own function, and its event names it", async () => {
  const { events } = await ask(
    question("mail::purge", "signalbox-reader"),
    configured
  );
  const ruleEvent = events.find((event) => event.action === "rules::never-run");
  assert.ok(ruleEvent);
  const decideEvent = events.find((event) => event.action === "rules::decide");
  assert.equal(decideEvent?.traceId, ruleEvent.traceId);
});

await test("rules::list gives each rule's sentence and whether it is on", async () => {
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
    ]
  );
  assert.equal(listed.whenNoRuleApplies.agent, "hold");
  // A person checks the rule against its examples, so the list carries them.
  assert.deepEqual(listed.rules[1]?.examples[2], {
    answer: "hold",
    says: "An agent sending from the home account is stopped for a person.",
  });
});

await test("before its stored settings are read, rules::decide refuses to answer, so the guard counts the rules as away", async () => {
  // The real settings layer, with no configuration worker to read from.
  const live = serve(decideLive, ...rulesLive).pipe(
    Layer.provide(settings.layer),
    Layer.provideMerge(testLayer({ name: "signalbox-rules" }))
  );
  const answer = await Effect.runPromise(
    Effect.result(
      call(decide, question("mail::purge", "signalbox-reader"))
    ).pipe(Effect.provide(live))
  );
  assert.ok(
    answer._tag === "Failure" && answer.failure instanceof RulesNotReady
  );
});

await test("a rule that fails to answer refuses the call, without quoting its sentence", async () => {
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
        name: "signalbox-rules",
      })
    )
  );
  const decided = await Effect.runPromise(
    call(
      decide,
      question("mail::read", "signalbox-reader", {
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
