import assert from "node:assert/strict";

import { Effect, Layer, Ref } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { makeClasses, store } from "../src/classes.ts";
import { preCall } from "../src/contracts.ts";
import { decide, keyOf } from "../src/decide.ts";
import type { Choice, Known, Registered, Registry } from "../src/decide.ts";
import { hook, preCallLive } from "../src/guard.ts";
import { originOf } from "../src/person-chats.ts";
import type { Origin } from "../src/person-chats.ts";
import { settings } from "../src/settings.ts";

const LIST = "session::list";
const SEND = "harness::send";

const fn = (
  function_id: string,
  { calledBy = false, namespace = "default" } = {}
): Registered => ({
  description: `${function_id} does something.`,
  function_id,
  marks: { calledBy, onBehalf: undefined, readOnly: false },
  namespace,
  version: "1.0.0",
  worker: "harness",
});

const registryOf = (...fns: readonly Registered[]): Registry =>
  new Map(fns.map((each) => [keyOf(each.namespace, each.function_id), each]));

const RULES = {
  unlimitedHarnesses: [],
  limitedNever: [],
  limitedToTurns: [],
  personAnyHarness: [],
  personChats: [LIST],
  personHarnesses: ["claude-code", "codex"],
  personTurns: [SEND],
} as const;

const known = (overrides: Partial<Known> = {}): Known => ({
  ...RULES,
  asks: [],
  classes: new Map(),
  deny: [],
  mode: "default_deny",
  reads: [],
  registry: registryOf(fn(LIST), fn(SEND), fn("harness::stop")),
  reviewedWorkers: [],
  ...overrides,
});

const PERSONS: Origin = { chat: true, harness: "claude-code", turn: true };
const LATER: Origin = { ...PERSONS, turn: false };

const said = (functionId: string, from?: Origin, over: Partial<Known> = {}) =>
  decide(known(over), {
    functionId,
    namespace: "default",
    ...(from !== undefined && { from }),
  });

const basisOf = (...args: Parameters<typeof said>) => said(...args).basis;

test("a person's chat may use both kinds, and one whose turn came from outside only the first", () => {
  const runs = {
    asks: false,
    basis: "persons_chat",
    changes: true,
    decision: "continue",
  };
  assert.deepEqual(said(LIST, PERSONS), runs);
  assert.deepEqual(said(SEND, PERSONS), runs);
  assert.deepEqual(said(LIST, LATER), runs);
  assert.deepEqual(said(SEND, LATER), {
    basis: "not_persons_turn",
    decision: "deny",
    worker: "harness",
  });
});

test("a call nobody says a person started is refused: another harness, none, or none allowed", () => {
  for (const from of [
    undefined,
    { ...PERSONS, chat: false },
    { ...PERSONS, harness: undefined },
    { ...PERSONS, harness: "iii" },
    { ...PERSONS, harness: "claude-code-2" },
  ]) {
    assert.equal(basisOf(LIST, from), "not_persons_chat");
    assert.equal(basisOf(SEND, from), "not_persons_chat");
  }
  assert.equal(
    basisOf(SEND, PERSONS, { personHarnesses: [] }),
    "not_persons_chat"
  );
});

test("a function open in every harness still needs a person's chat where it needs one", () => {
  const over = { personAnyHarness: [LIST, SEND] };
  const own: Origin = { ...PERSONS, harness: "iii" };
  assert.equal(basisOf(LIST, own, over), "persons_chat");
  assert.equal(
    basisOf(LIST, own, { ...over, personHarnesses: [] }),
    "persons_chat"
  );
  for (const from of [
    undefined,
    { ...own, chat: false },
    { ...own, harness: undefined },
  ]) {
    assert.equal(basisOf(LIST, from, over), "not_persons_chat");
  }
  // The list opens nothing by itself.
  assert.equal(
    basisOf("harness::stop", own, { personAnyHarness: ["harness::stop"] }),
    "unclassified"
  );
});

test("in iii's own chats such a function that needs the turn goes by the turn alone", () => {
  const over = { personAnyHarness: [SEND] };
  const older: Origin = { chat: false, harness: "iii", turn: true };
  assert.equal(basisOf(SEND, older, over), "persons_chat");
  assert.equal(
    basisOf(SEND, { ...older, turn: false }, over),
    "not_persons_turn"
  );
  // Of every other harness both, and in iii's own chats nothing the list doesn't name.
  for (const harness of ["claude-code", "acp-codex", "acp-gemini", "iii-2"]) {
    assert.equal(
      basisOf(SEND, { ...older, harness }, over),
      "not_persons_chat"
    );
  }
  assert.equal(basisOf(SEND, older), "not_persons_chat");
});

test("a function in both lists needs the turn too", () => {
  const both = { personChats: [SEND, LIST] };
  assert.equal(basisOf(SEND, LATER, both), "not_persons_turn");
  assert.equal(basisOf(LIST, LATER, both), "persons_chat");
});

const chosen = (cls: Choice["cls"]): Partial<Known> => ({
  classes: new Map([
    [keyOf("default", SEND), { cls, version: "1.0.0", worker: "harness" }],
  ]),
});

test("nothing else said of the function opens it to other chats", () => {
  for (const over of [
    { reads: [SEND] },
    { asks: [SEND] },
    { reviewedWorkers: ["harness"] },
    chosen("reads"),
    chosen("asks"),
  ]) {
    assert.equal(basisOf(SEND, LATER, over), "not_persons_turn");
    assert.equal(basisOf(SEND, undefined, over), "not_persons_chat");
    assert.equal(said(SEND, PERSONS, over).decision, "continue");
  }
  // What asks still asks, there too.
  for (const over of [{ asks: [SEND] }, chosen("asks")]) {
    const verdict = said(SEND, PERSONS, over);
    assert.ok(verdict.decision === "continue" && verdict.asks);
  }
});

test("a person's chat opens nothing that is refused by name, nor anything the lists don't name", () => {
  const never = new Map<string, Choice>([
    [
      keyOf("default", SEND),
      { cls: "never", version: "1.0.0", worker: "harness" },
    ],
  ]);
  assert.equal(basisOf(SEND, PERSONS, { deny: ["harness::*"] }), "list");
  assert.equal(said(SEND, PERSONS, { classes: never }).decision, "deny");
  assert.equal(basisOf("harness::stop", PERSONS), "unclassified");
  assert.equal(
    basisOf(SEND, PERSONS, {
      registry: registryOf(fn(SEND, { calledBy: true })),
    }),
    "called_by"
  );
  // A pattern names nothing here: each function is named by itself.
  assert.equal(
    basisOf(SEND, PERSONS, { personChats: ["*"], personTurns: ["harness::*"] }),
    "unclassified"
  );
});

test("an entry for one namespace leaves the function of another closed, and so a call that names none", () => {
  const over = {
    personTurns: [`default/${SEND}`],
    registry: registryOf(fn(SEND), fn(SEND, { namespace: "laptop" })),
  };
  assert.equal(basisOf(SEND, PERSONS, over), "persons_chat");
  for (const namespace of ["laptop", undefined]) {
    assert.equal(
      decide(known(over), { from: PERSONS, functionId: SEND, namespace })
        .decision,
      "deny"
    );
  }
});

test("only the harness's plain yes counts as one", () => {
  const no = { chat: false, harness: "codex", turn: false };
  for (const byPerson of [
    undefined,
    null,
    true,
    "yes",
    ["chat", "turn"],
    {},
    { chat: "true", turn: 1 },
    { by_person: { chat: true, turn: true } },
  ]) {
    assert.deepEqual(originOf("codex", byPerson), no);
  }
  assert.deepEqual(originOf("codex", { chat: true }), { ...no, chat: true });
  for (const harness of [undefined, null, 1, ["codex"], { name: "codex" }]) {
    assert.equal(originOf(harness, {}).harness, undefined);
  }
});

const HARNESS = { worker: "harness" } as const;

const ask = async (
  input: typeof preCall.input.Type,
  caller: TestLayerOptions["caller"] = HARNESS
) => {
  const registry = Ref.makeUnsafe<Registry | undefined>(
    registryOf(fn(LIST), fn(SEND))
  );
  const classes = makeClasses();
  const events: WideEvent[] = [];
  const observed: unknown[] = [];
  const worker = hook(Ref.makeUnsafe(false)).pipe(
    Layer.provideMerge(serve(preCallLive(registry, classes))),
    Layer.provide(
      settings.of({
        holdServersAlsoIn: [],
        ...RULES,
        asks: [],
        changesNeedGate: false,
        deny: [],
        mode: "default_deny",
        ownSessionReads: [],
        rateLimits: [],
        readOnlyOnly: [],
        reads: [],
        reviewedWorkers: [],
        trustedMcpServers: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(
      testLayer({
        caller,
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
        onObserve: ({ source }) => {
          observed.push(source);
        },
      })
    )
  );
  const answer = await Effect.runPromise(
    call(preCall, input).pipe(Effect.provide(worker))
  );
  return { answer, events, observed };
};

const sending = { function_id: SEND, namespace: "default" };

test("on the worker: a person's turn runs it, and one from outside is told to say so at once", async () => {
  const open = await ask({
    by_person: { chat: true, turn: true },
    call: sending,
    harness: "claude-code",
    session_id: "s-1",
  });
  assert.deepEqual(open.answer, { decision: "continue" });
  const { answer, events } = await ask({
    by_person: { chat: true, turn: false },
    call: sending,
    harness: "claude-code",
    session_id: "s-1",
  });
  assert.equal(answer.decision, "deny");
  assert.match(
    answer.reason ?? "",
    /^harness::send of harness did not run\. .*came from outside.*Tell the person at once and don't look for another way: their next message here/u
  );
  assert.match(
    JSON.stringify(events),
    /"from":\{"chat":true,"harness":"claude-code","turn":false\}/u
  );
});

test("on the worker: the hook input as the harness writes it runs the call, and runs it again after a yes", async () => {
  // Word for word what its own test holds at the hook, fields the guard doesn't read among them.
  const input = {
    by_person: { chat: true, turn: true },
    call: {
      arguments: {},
      function_id: SEND,
      id: "c1",
      implicit_namespace: "default",
      namespace: "default",
    },
    depth: 0,
    harness: "claude-code",
    own_namespace: "default",
    point: "pre_call",
    session_id: "s_1",
    step: 0,
    turn_id: "t_1",
  };
  const again = { ...input, resume_after: "approval::gate" };
  const answers = await Promise.all([ask(input), ask(again)]);
  for (const { answer } of answers) {
    assert.deepEqual(answer, { decision: "continue" });
  }
});

test("on the worker: the guard takes this from the harness's own call", async () => {
  const input = {
    by_person: { chat: true, turn: true },
    call: sending,
    harness: "claude-code",
    session_id: "s-1",
  };
  const callers = [
    { worker: "mcp-server" },
    { worker: "harness", recognised: "elsewhere" },
    // No name at all.
    { worker: "" },
  ] as const;
  const answers = await Promise.all(
    callers.map(async (caller) => await ask(input, caller))
  );
  for (const { answer } of answers) {
    assert.equal(answer.decision, "deny");
    assert.match(answer.reason ?? "", /only for chats the person started/u);
  }
});

test("on the worker: while the engine doesn't say who called, no call goes on", async () => {
  const unanswered = { recognised: "unanswered", worker: "harness" } as const;
  const calls = [
    { by_person: { chat: true, turn: true }, call: sending },
    { call: { function_id: "notes::list" } },
  ];
  await Promise.all(
    calls.map(async (input) => {
      await assert.rejects(
        ask({ ...input, session_id: "s-1" }, unanswered),
        /did not say who called agent-guard::pre-call/u
      );
    })
  );
});

test("on the worker: what an agent writes into the call's arguments says nothing of where it comes from", async () => {
  const yes = {
    by_person: { chat: true, turn: true },
    harness: "claude-code",
  };
  const { answer } = await ask({
    call: { ...sending, arguments: yes },
    session_id: "s-1",
  });
  assert.equal(answer.decision, "deny");
  assert.match(answer.reason ?? "", /only for chats the person started/u);
});

test("on the worker: an odd value from the harness refuses this function and fails no other call", async () => {
  const odd = { by_person: "yes", harness: 7, session_id: "s-1" };
  const refused = await ask({ ...odd, call: sending });
  assert.equal(refused.answer.decision, "deny");
  assert.match(
    refused.answer.reason ?? "",
    /only for chats the person started/u
  );
});

test("on the worker: a yes given hours later doesn't help once the turn isn't the person's any more", async () => {
  const { answer } = await ask({
    by_person: { chat: true, turn: false },
    call: sending,
    harness: "claude-code",
    resume_after: "approval::gate",
    session_id: "s-1",
  });
  assert.equal(answer.decision, "deny");
});

test("the hook asks the harness for both fields", async () => {
  const { observed } = await ask({ call: sending });
  const asked = JSON.stringify(observed);
  assert.match(asked, /"harness","by_person","resume_after"/u);
});
