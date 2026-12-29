// What needs a person runs only on a person's allow of exactly it. smart-home::actions::ask keeps a
// quote; smart-home::actions::call-sensitive runs it once, only when approval-gate keeps a receipt for a
// person's allow of exactly that call (person-approval), and the quote is the one offered, unused
// and showing the same words. Everything else is refused, and nothing reaches the backend.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import {
  asTheGateAsks,
  GateStandIn,
  toldOtherwise,
} from "person-approval/testing";
import { test } from "vitest";

import {
  askAction,
  callSensitive,
  describeSensitive,
} from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import { fakeBackend } from "./fake-backend.ts";

const SESSION = "session-1";
const inSession = { metadata: { __harness_session: SESSION } };
// The test's own calls come from the agent harness, as an agent's do on an engine.
const HARNESS = { worker: "harness" };

const unlock = {
  action: "lock.unlock",
  data: { note: "pin-zxq" },
  target: { entities: ["fake:lock.front_door"] },
};

/** The layer and a backend, with the gate standing in; `null` for calls from no harness. */
const setup = (caller: { readonly worker: string } | null = HARNESS) => {
  const gate = new GateStandIn();
  const { fake, live } = fakeBackend("fake");
  const home = withHome(
    [...live, gate.consume],
    caller === null ? {} : { caller }
  );
  return { ...home, fake, gate };
};

type Run = ReturnType<typeof setup>["run"];

const quoted = async (run: Run) => {
  const asked = await run(call(askAction, unlock));
  assert.ok(asked._tag === "Success");
  return { quote: asked.success.quote, words: asked.success.words };
};

/** A call-sensitive's refusal: its tag and, from person-approval, its reason. */
const refusalOf = async (run: Run, input: typeof callSensitive.input.Type) => {
  const result = await run(call(callSensitive, input, inSession));
  assert.ok(result._tag === "Failure", "it ran");
  const { failure } = result;
  return failure._tag === "NeedsPersonApproval" ||
    failure._tag === "QuoteRefused"
    ? [failure._tag, failure.reason]
    : [failure._tag];
};

test("ask runs nothing and says, in words, what a person would allow", async () => {
  const { fake, run } = setup();
  const asked = await quoted(run);
  assert.equal(
    asked.words,
    'lock.unlock on fake:lock.front_door (Front door, in fake:hallway), with note "pin-zxq"'
  );
  assert.equal(fake.acted.length, 0);
});

test("a call carrying a code is refused before any quote: the backend keeps codes", async () => {
  const { fake, run } = setup();
  const keys = ["code", "CODE", "pin", "alarm_code", "door_pin", "passcode"];
  const asked = await Promise.all(
    keys.map(
      async (key) =>
        await run(call(askAction, { ...unlock, data: { [key]: "pin-zxq" } }))
    )
  );
  assert.deepEqual(
    asked.map((result) =>
      result._tag === "Failure" ? result.failure._tag : "quoted"
    ),
    keys.map(() => "Refused")
  );
  assert.deepEqual(fake.acted, []);
});

test("a person's allow of exactly this call runs it, once", async () => {
  const { fake, gate, run } = setup();
  const input = await quoted(run);
  gate.allow(callSensitive, input, SESSION);
  const ran = await run(call(callSensitive, input, inSession));
  assert.ok(ran._tag === "Success", JSON.stringify(ran));
  assert.deepEqual(fake.acted, [
    {
      action: "lock.unlock",
      data: { note: "pin-zxq" },
      target: { entities: ["lock.front_door"] },
    },
  ]);
  // The same allow again: the receipt is spent.
  assert.deepEqual(await refusalOf(run, input), [
    "NeedsPersonApproval",
    "allow_used",
  ]);
  // A second allow of the same call: the quote is used up.
  gate.allow(callSensitive, input, SESSION);
  assert.deepEqual(await refusalOf(run, input), ["QuoteRefused", "used"]);
  assert.equal(fake.acted.length, 1);
});

test("a hold, a standing rule, a grant and full mode leave no receipt, so each is refused", async () => {
  const { fake, gate, run } = setup();
  const quotes = await Promise.all(
    (["hold", "allow_rule", "grant", "full"] as const).map(async (mode) => {
      const input = await quoted(run);
      gate.decide(mode, SESSION, callSensitive.id, input);
      return input;
    })
  );
  const outcomes = await Promise.all(
    quotes.map(async (input) => await refusalOf(run, input))
  );
  assert.deepEqual(
    outcomes,
    quotes.map(() => ["NeedsPersonApproval", "not_allowed"])
  );
  assert.equal(fake.acted.length, 0);
});

test("a call not made by the agent harness, from no named caller, or with no session, is refused even when allowed", async () => {
  const another = setup({ worker: "another-worker" });
  const input = await quoted(another.run);
  another.gate.allow(callSensitive, input, SESSION);
  assert.deepEqual(await refusalOf(another.run, input), [
    "NeedsPersonApproval",
    "not_through_harness",
  ]);
  const unnamed = setup(null);
  const unnamedInput = await quoted(unnamed.run);
  unnamed.gate.allow(callSensitive, unnamedInput, SESSION);
  assert.deepEqual(await refusalOf(unnamed.run, unnamedInput), [
    "NeedsPersonApproval",
    "caller_unnamed",
  ]);
  const viaHarness = setup();
  const other = await quoted(viaHarness.run);
  viaHarness.gate.allow(callSensitive, other, SESSION);
  const noSession = await viaHarness.run(call(callSensitive, other));
  assert.ok(
    noSession._tag === "Failure" &&
      noSession.failure._tag === "NeedsPersonApproval" &&
      noSession.failure.reason === "not_through_harness"
  );
  assert.equal(
    another.fake.acted.length +
      unnamed.fake.acted.length +
      viaHarness.fake.acted.length,
    0
  );
});

test("an allow of other words, another quote or another session is refused", async () => {
  const { fake, gate, run } = setup();
  const input = await quoted(run);
  const other = await quoted(run);
  gate.allow(
    callSensitive,
    { ...input, words: `${input.words}, and more` },
    SESSION
  );
  gate.allow(callSensitive, other, SESSION);
  gate.allow(callSensitive, input, "another-session");
  assert.deepEqual(await refusalOf(run, input), [
    "NeedsPersonApproval",
    "arguments_changed",
  ]);
  // Words other than the quote's, even allowed as such, do not spend the quote.
  const changed = { quote: input.quote, words: "lock.lock" };
  gate.allow(callSensitive, changed, SESSION);
  assert.deepEqual(await refusalOf(run, changed), ["QuoteRefused", "changed"]);
  assert.equal(fake.acted.length, 0);
});

test("a message to a person needs that allow too", async () => {
  const { fake, run } = setup();
  const asked = await run(
    call(askAction, {
      action: "notify.send_message",
      data: { message: "Hello" },
    })
  );
  assert.ok(asked._tag === "Success");
  assert.deepEqual(asked.success.matched, ["notify.send_message"]);
  assert.deepEqual(
    await refusalOf(run, {
      quote: asked.success.quote,
      words: asked.success.words,
    }),
    ["NeedsPersonApproval", "not_allowed"]
  );
  assert.equal(fake.acted.length, 0);
});

test("the person deciding reads the quote's words", async () => {
  const { run } = setup();
  const input = await quoted(run);
  const described = await run(call(describeSensitive, { arguments: input }));
  assert.ok(described._tag === "Success");
  assert.equal(described.success.summary, input.words);
});

test("a call with a field it does not take is said to be refused, on the card too", async () => {
  const { run } = setup();
  const input = await quoted(run);
  const lines = async (calls: readonly Schema.Json[]) =>
    await Promise.all(
      calls.map(async (sent) => {
        const described = await run(
          call(asTheGateAsks(describeSensitive), { arguments: sent })
        );
        assert.ok(described._tag === "Success");
        return described.success.summary;
      })
    );
  assert.deepEqual(await lines([{ ...input, note: "now" }]), [
    'This will be refused: it takes no field "note"',
  ]);
  assert.deepEqual(
    await toldOtherwise({
      calls: [input],
      contract: callSensitive,
      describe: describeSensitive,
      lines,
    }),
    []
  );
});

test("neither the data nor the target ids reach a wide event", async () => {
  const { events, gate, run } = setup();
  const input = await quoted(run);
  gate.allow(callSensitive, input, SESSION);
  const ran = await run(call(callSensitive, input, inSession));
  assert.ok(ran._tag === "Success");
  const logged = JSON.stringify(events);
  // Neither the data nor what it acts on reaches the engine's logs.
  assert.ok(!logged.includes("pin-zxq"));
  assert.ok(!logged.includes("front_door"));
});
