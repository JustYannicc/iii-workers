// Chats of other harnesses may do less: what they may call only in a person's turn, and what never.
import assert from "node:assert/strict";

import { Effect, Layer, Ref } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { preCall } from "../src/contracts.ts";
import { decide, keyOf } from "../src/decide.ts";
import type { Call, Choice, Known, Registered } from "../src/decide.ts";
import { hook, preCallLive } from "../src/guard.ts";
import type { Asked } from "../src/limited-harnesses.ts";
import type { Origin } from "../src/person-chats.ts";
import { settings } from "../src/settings.ts";

const READ = "tracker::issues::get";
const ASKS = "tracker::comments::create";
const NEVER = "reader::messages::list";
const FREE = "weather::now";

const fn = (function_id: string, namespace = "default"): Registered => ({
  description: `${function_id} does something.`,
  function_id,
  marks: { calledBy: false, onBehalf: undefined, readOnly: true },
  namespace,
  version: "1.0.0",
  worker: function_id.split("::", 1).join(""),
});
const REGISTRY = new Map(
  [READ, ASKS, NEVER, FREE].map((id) => [keyOf("default", id), fn(id)])
);

const RULES = {
  asks: [ASKS],
  deny: ["tracker::issues::purge"],
  limitedNever: ["reader::*"],
  limitedToTurns: ["tracker::*"],
  personAnyHarness: [],
  personChats: [],
  personHarnesses: [],
  personTurns: [],
  reads: [READ, NEVER, FREE],
  reviewedWorkers: [],
  unlimitedHarnesses: ["iii"],
} as const;
const known = (over: Partial<Known> = {}): Known => ({
  ...RULES,
  classes: new Map(),
  mode: "default_deny",
  registry: REGISTRY,
  ...over,
});

const TURN: Origin = { chat: true, harness: "claude-code", turn: true };
const LATER: Origin = { ...TURN, turn: false };
const asHarness = (from: Origin): Asked => ({ by: "harness", from });
const said = (
  functionId: string,
  asked: Asked | undefined,
  over: Partial<Known> = {},
  more: Partial<Call> = {}
) => {
  const verdict = decide(known(over), {
    functionId,
    namespace: "default",
    ...(asked !== undefined && { asked, from: asked.from }),
    ...more,
  });
  return verdict.decision === "deny" ? verdict.basis : "goes on";
};

test("in a person's turn a limited harness's chat reads as every other one", () => {
  assert.equal(said(READ, asHarness(TURN)), "goes on");
  assert.equal(said(ASKS, asHarness(TURN)), "goes on");
  // Who opened the chat is not asked: the turn is.
  assert.equal(said(READ, asHarness({ ...TURN, chat: false })), "goes on");
});

test("in any other turn it does not, whether the function reads or asks", () => {
  assert.equal(said(READ, asHarness(LATER)), "harness_turn");
  assert.equal(said(ASKS, asHarness(LATER)), "harness_turn");
  assert.equal(said(FREE, asHarness(LATER)), "goes on");
});

test("what is never for it is refused in every turn", () => {
  assert.equal(said(NEVER, asHarness(TURN)), "harness_never");
  assert.equal(said(NEVER, asHarness(LATER)), "harness_never");
  // Named by both lists, it is never.
  assert.equal(
    said(NEVER, asHarness(TURN), { limitedToTurns: ["*"] }),
    "harness_never"
  );
});

test("the harnesses named free, and agents outside a chat, are not limited", () => {
  const door: Asked = {
    by: "other",
    from: { chat: false, harness: undefined, turn: false },
  };
  for (const asked of [door, asHarness({ ...LATER, harness: "iii" })]) {
    assert.equal(said(READ, asked), "goes on");
    assert.equal(said(NEVER, asked), "goes on");
  }
});

// Prevents: an agent installed later, or found while the engine runs, getting more than the ones known.
test("a harness nobody named is limited from its first call", () => {
  for (const harness of ["brand-new-agent", "iii-2", "III", ""]) {
    const from = { ...LATER, harness };
    assert.equal(said(READ, asHarness(from)), "harness_turn", harness);
    assert.equal(said(NEVER, asHarness(from)), "harness_never", harness);
    assert.equal(said(FREE, asHarness(from)), "goes on", harness);
    assert.equal(
      said(READ, asHarness({ ...from, turn: true })),
      "goes on",
      harness
    );
  }
});

test("a call of which it is not known who makes it, or in which harness, is held to the limits", () => {
  for (const asked of [
    undefined,
    { by: "unknown", from: TURN } as const,
    asHarness({ ...LATER, harness: undefined }),
  ]) {
    assert.equal(said(READ, asked), "harness_turn");
    assert.equal(said(NEVER, asked), "harness_never");
  }
});

test("the lists only refuse: they open nothing, and `deny` comes first", () => {
  assert.equal(said(READ, asHarness(TURN), { reads: [] }), "unclassified");
  assert.equal(said("tracker::issues::purge", asHarness(LATER)), "list");
  const own = new Map([
    [
      keyOf("default", NEVER),
      { cls: "reads", version: "1.0.0", worker: "reader" } as const,
    ],
  ]);
  assert.equal(said(NEVER, asHarness(TURN), { classes: own }), "harness_never");
});

test("never wins over what is open in a person's turn", () => {
  const open = {
    personHarnesses: ["claude-code"],
    personTurns: [NEVER],
  };
  assert.equal(
    said(NEVER, asHarness(TURN), { ...open, limitedNever: [] }),
    "goes on"
  );
  assert.equal(said(NEVER, asHarness(TURN), open), "harness_never");
});

test("with no harness named free every one is limited, and with neither list none is", () => {
  const own = asHarness({ ...LATER, harness: "iii" });
  const noneFree = { unlimitedHarnesses: [] };
  assert.equal(said(READ, own, noneFree), "harness_turn");
  assert.equal(said(NEVER, own, noneFree), "harness_never");
  const noLimits = { ...noneFree, limitedNever: [], limitedToTurns: [] };
  for (const asked of [undefined, own, asHarness(LATER)]) {
    assert.equal(said(READ, asked, noLimits), "goes on");
    assert.equal(said(NEVER, asked, noLimits), "goes on");
  }
});

test("they hold in mode list too, and before the engine's functions are read", () => {
  const list = { mode: "list" } as const;
  assert.equal(said(NEVER, asHarness(TURN), list), "harness_never");
  assert.equal(said(READ, asHarness(LATER), list), "harness_turn");
  assert.equal(said(READ, asHarness(TURN), list), "goes on");
  assert.equal(
    said(NEVER, asHarness(TURN), { ...list, registry: undefined }),
    "harness_never"
  );
});

test("a pattern with a namespace holds also for a call that names none", () => {
  const over = { limitedNever: ["laptop/reader::*"] };
  const registry = new Map([
    ...REGISTRY,
    [keyOf("laptop", NEVER), fn(NEVER, "laptop")],
  ]);
  const nowhere = { namespace: undefined };
  assert.equal(
    said(NEVER, asHarness(TURN), { ...over, registry }, nowhere),
    "harness_never"
  );
  assert.equal(said(NEVER, asHarness(TURN), { ...over, registry }), "goes on");
});

const ask = async (
  input: typeof preCall.input.Type,
  caller: NonNullable<TestLayerOptions["caller"]>
) => {
  const registry = Ref.makeUnsafe<Known["registry"]>(REGISTRY);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const events: WideEvent[] = [];
  const { asks: _asks, ...rules } = RULES;
  const worker = hook(Ref.makeUnsafe(false)).pipe(
    Layer.provideMerge(serve(preCallLive(registry, classes))),
    Layer.provide(
      settings.of({
        ...rules,
        asks: [],
        changesNeedGate: false,
        mode: "default_deny",
        ownSessionReads: [],
        rateLimits: [],
        readOnlyOnly: [],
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
      })
    )
  );
  const answer = await Effect.runPromise(
    call(preCall, input).pipe(Effect.provide(worker))
  );
  return { answer, events };
};
const of = (function_id: string, turn: boolean, harness = "claude-code") => ({
  by_person: { chat: true, turn },
  call: { function_id, namespace: "default" },
  harness,
  session_id: "s-1",
});
const HARNESS = { worker: "harness" } as const;

test("on the worker: a read runs in a person's turn, and in another one the agent hears what to do", async () => {
  const open = await ask(of(READ, true), HARNESS);
  assert.deepEqual(open.answer, { decision: "continue" });
  const { answer, events } = await ask(of(READ, false), HARNESS);
  assert.equal(answer.decision, "deny");
  assert.match(
    answer.reason ?? "",
    /^tracker::issues::get did not run\. .*Tell the person at once and don't look for another way: their next message here/u
  );
  const event = events.find(({ action }) => action === preCall.id);
  assert.deepEqual(event?.guard, {
    basis: "harness_turn",
    decision: "deny",
    from: { chat: true, harness: "claude-code", turn: false },
    function: READ,
    matched: "tracker::*",
    mode: "default_deny",
    session: "s-1",
  });
});

test("on the worker: what is never for these chats says so, a new harness's too, and iii's own chats keep it", async () => {
  const refused = await Promise.all([
    ask(of(NEVER, true), HARNESS),
    ask(of(NEVER, true, "brand-new-agent"), HARNESS),
  ]);
  for (const { answer } of refused) {
    assert.equal(answer.decision, "deny");
    assert.match(answer.reason ?? "", /not for agents in this kind of chat/u);
  }
  const own = await ask(of(NEVER, false, "iii"), HARNESS);
  assert.deepEqual(own.answer, { decision: "continue" });
});

test("on the worker: only the harness's own word counts for who runs the chat", async () => {
  // A door for agents outside a chat asks in its own name and is not limited.
  const door = await ask(
    { call: { function_id: READ, namespace: "default" } },
    { worker: "mcp-server" }
  );
  assert.deepEqual(door.answer, { decision: "continue" });
  // One that calls itself the harness on another worker's connection does not get by.
  const { answer } = await ask(of(READ, true, "iii"), {
    recognised: "elsewhere",
    worker: "harness",
  });
  assert.equal(answer.decision, "deny");
});
