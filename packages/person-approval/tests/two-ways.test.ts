// The two ways a call a person decided comes in: released by the agent harness, or run by
// approval-gate itself for a client outside iii's chats. The name and the stamp have to be the same
// way's, and then the receipt decides by the same rules.
import assert from "node:assert/strict";

import { Effect, Layer, Option, Schema } from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { CallOptions, IIIWorker, TestLayerOptions } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  approvalOf,
  consumeReceipt,
  NeedsPersonApproval,
  requirePersonApproval,
} from "../src/index.ts";
import { engineInfo, GATE_CALLER, GateStandIn } from "../src/testing.ts";
import type { Signing } from "../src/testing.ts";

const order = defineFunction({
  description: "Places an order.",
  error: NeedsPersonApproval,
  id: "shop::order::place",
  input: Schema.Struct({ item: Schema.String, quantity: Schema.Int }),
  onBehalf: "spends",
  output: Schema.Struct({ placed: Schema.Boolean }),
});

const placed: unknown[] = [];
const orderLive = implement(order, () =>
  Effect.gen(function* placeOrder() {
    const approved = yield* requirePersonApproval(order);
    // What a kit would act on: the proof's own arguments, never the input's.
    placed.push(
      approvalOf(approved).pipe(
        Option.map((approval) => approval.arguments),
        Option.getOrUndefined
      )
    );
    return { placed: true };
  })
);

const gate = new GateStandIn();
const milk = { item: "milk", quantity: 2 };
const SESSION = `out_${"0".repeat(32)}`;
const HARNESS_CALLER = { worker: "harness" };
const gateStamp = { __approval_session: SESSION };
const harnessStamp = { __harness_session: SESSION };

const fresh = () => {
  gate.clear();
  placed.length = 0;
};

const Through = Schema.Struct({
  personApproval: Schema.Struct({ through: Schema.String }),
});
const throughOf = Schema.decodeUnknownOption(Through);

/** Runs a call as `caller`'s; how it ended, and which way an approved one says it came. */
const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  caller: { readonly worker: string } | undefined
) => {
  const through: string[] = [];
  const heard: TestLayerOptions = {
    onEvent: (event) => {
      for (const said of Option.toArray(throughOf(event))) {
        through.push(said.personApproval.through);
      }
    },
  };
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        serve(orderLive, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(
            testLayer(caller === undefined ? heard : { ...heard, caller })
          )
        )
      )
    )
  );
  const ended =
    result._tag === "Failure" && Schema.is(NeedsPersonApproval)(result.failure)
      ? result.failure.reason
      : result._tag;
  return { ended, result, through };
};

/** A gate with nothing decided, and with its key, which the worker checks its answers with. */
const freshSigned = () => {
  fresh();
  onTestFinished(gate.holdKey());
};
const signs = (signing: Omit<Signing, "key">) => {
  assert.ok(gate.signing);
  gate.signing = { ...gate.signing, ...signing };
};

test("a call the gate runs after the person's yes goes through, once, and its receipt is gone afterwards", async () => {
  freshSigned();
  const { ended, result, through } = await run(
    gate.runAfterYes(order, milk),
    GATE_CALLER
  );
  assert.equal(ended, "Success", JSON.stringify(result));
  assert.deepEqual(placed, [milk]);
  assert.deepEqual(through, ["approval-gate"]);
  assert.equal(gate.size, 0);
});

test("the harness's way is as it was, and says so", async () => {
  fresh();
  gate.allow(order, milk, SESSION);
  const { ended, through } = await run(
    call(order, milk, { metadata: harnessStamp }),
    HARNESS_CALLER
  );
  assert.equal(ended, "Success");
  assert.deepEqual(through, ["harness"]);
});

// A receipt is there for the session each of these names, so only the way in refuses them.
const wrongWays: readonly (readonly [
  string,
  { readonly worker: string } | undefined,
  CallOptions["metadata"],
])[] = [
  ["the gate's name without a stamp", GATE_CALLER, undefined],
  [
    "the gate's name with an empty stamp",
    GATE_CALLER,
    { __approval_session: "" },
  ],
  [
    "the gate's name with a stamp that is no text",
    GATE_CALLER,
    { __approval_session: 1 },
  ],
  ["the gate's stamp from another worker", { worker: "shop" }, gateStamp],
  ["the gate's stamp from the harness", HARNESS_CALLER, gateStamp],
  ["the harness's stamp from the gate", GATE_CALLER, harnessStamp],
  ["both stamps from the gate", GATE_CALLER, { ...gateStamp, ...harnessStamp }],
  [
    "both stamps from the harness",
    HARNESS_CALLER,
    { ...gateStamp, ...harnessStamp },
  ],
  [
    "the harness's stamp beside an empty one of the gate's",
    HARNESS_CALLER,
    { ...harnessStamp, __approval_session: "" },
  ],
];
for (const [what, caller, metadata] of wrongWays) {
  test(`${what} is refused as not_through_harness, without asking the gate`, async () => {
    fresh();
    gate.allowShownWhole(order, milk, SESSION);
    const { ended, result } = await run(
      call(order, milk, metadata === undefined ? {} : { metadata }),
      caller
    );
    assert.equal(ended, "not_through_harness");
    assert.ok(
      result._tag === "Failure" &&
        Schema.is(NeedsPersonApproval)(result.failure) &&
        result.failure.message.includes(
          "neither through the agent harness nor from approval-gate"
        )
    );
    assert.deepEqual(gate.asked, []);
    assert.equal(gate.size, 1);
    assert.deepEqual(placed, []);
  });
}

test("the gate's stamp without a caller name is refused as unnamed", async () => {
  fresh();
  gate.allow(order, milk, SESSION);
  const { ended } = await run(
    call(order, milk, { metadata: gateStamp }),
    undefined
  );
  assert.equal(ended, "caller_unnamed");
  assert.deepEqual(gate.asked, []);
});

test("the gate's name and stamp prove nothing without a receipt for that session", async () => {
  freshSigned();
  const stamped = call(order, milk, { metadata: gateStamp });
  const unheld = await run(stamped, GATE_CALLER);
  assert.equal(unheld.ended, "not_allowed");
  // A person's yes in a chat is no yes here.
  gate.allow(order, milk, "s_1");
  const inAChat = await run(stamped, GATE_CALLER);
  assert.equal(inAChat.ended, "not_allowed");
  assert.deepEqual(placed, []);
});

test("by the same rules as the harness's: once, and only for these arguments", async () => {
  freshSigned();
  gate.allow(order, milk, SESSION);
  const more = { item: "milk", quantity: 20 };
  const changed = await run(
    call(order, more, { metadata: gateStamp }),
    GATE_CALLER
  );
  assert.equal(changed.ended, "arguments_changed");
  const stamped = call(order, milk, { metadata: gateStamp });
  const first = await run(stamped, GATE_CALLER);
  assert.equal(first.ended, "Success");
  const again = await run(stamped, GATE_CALLER);
  assert.equal(again.ended, "allow_used");
  assert.deepEqual(placed, [milk]);
});

test("by the same rules as the harness's: signed for this session, or refused", async () => {
  freshSigned();
  const signed = await run(gate.runAfterYes(order, milk), GATE_CALLER);
  assert.equal(signed.ended, "Success");
  signs({ signs: (text) => ({ ...text, session_id: "s_1" }) });
  const forged = await run(gate.runAfterYes(order, milk), GATE_CALLER);
  assert.equal(forged.ended, "receipt_unsigned");
  gate.signing = undefined;
  const unsigned = await run(gate.runAfterYes(order, milk), GATE_CALLER);
  assert.equal(unsigned.ended, "receipt_unsigned");
  assert.deepEqual(placed, [milk]);
});

test("by the same rules as the harness's: more than the card shows needs a yes by someone shown it whole", async () => {
  freshSigned();
  const long = { item: "x".repeat(5000), quantity: 2 };
  const excerpt = await run(gate.runAfterYes(order, long), GATE_CALLER);
  assert.equal(excerpt.ended, "not_shown_in_full");
  const whole = await run(
    gate.runAfterYes(order, long, { shownWhole: true }),
    GATE_CALLER
  );
  assert.equal(whole.ended, "Success");
  assert.deepEqual(placed, [long]);
});

test("a function the gate runs cannot pass its approval on: what it calls sees that worker, not the gate", async () => {
  fresh();
  gate.allow(order, milk, SESSION);
  const relay = defineFunction({
    description: "Passes an order on, with the stamp it was given.",
    error: order.error,
    id: "shop::relay",
    input: Schema.Struct({}),
    output: Schema.Struct({ placed: Schema.Boolean }),
  });
  const relayLive = implement(relay, () =>
    Effect.gen(function* passOn() {
      const log = yield* EvlogLogger;
      log.set({ relay: true });
      return yield* call(order, milk, { metadata: gateStamp }).pipe(
        Effect.catchTag("CallFailed", Effect.die)
      );
    })
  );
  const result = await Effect.runPromise(
    Effect.result(call(relay, {}, { metadata: gateStamp })).pipe(
      Effect.provide(
        serve(relayLive, orderLive, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: GATE_CALLER }))
        )
      )
    )
  );
  assert.ok(
    result._tag === "Failure" &&
      Schema.is(NeedsPersonApproval)(result.failure) &&
      result.failure.reason === "not_through_harness"
  );
  assert.deepEqual(placed, []);
});

/** `approval::receipt::consume` answering an approval nobody signed. */
const unsignedConsume = (asked: unknown[]) =>
  implement(consumeReceipt, (input) =>
    Effect.sync(() => {
      asked.push(input);
      return { approved: true, decided_at: 1 };
    })
  );

/** An order whose approval nobody signed. */
const unsignedOrder = async (
  caller: { readonly worker: string },
  metadata: CallOptions["metadata"],
  item = "milk"
) => {
  const asked: unknown[] = [];
  const result = await Effect.runPromise(
    Effect.result(call(order, { item, quantity: 2 }, { metadata })).pipe(
      Effect.provide(
        serve(orderLive, unsignedConsume(asked)).pipe(
          Layer.provideMerge(testLayer({ caller }))
        )
      )
    )
  );
  return {
    asked: asked.length,
    ended:
      result._tag === "Failure" &&
      Schema.is(NeedsPersonApproval)(result.failure)
        ? result.failure.reason
        : result._tag,
  };
};

test("without the receipt key, a call that comes as the gate's own is refused before anything is asked", async () => {
  fresh();
  assert.deepEqual(await unsignedOrder(GATE_CALLER, gateStamp), {
    asked: 0,
    ended: "receipt_unsigned",
  });
  // Nor does one too long for the card read as anything else.
  assert.deepEqual(
    await unsignedOrder(GATE_CALLER, gateStamp, "x".repeat(5000)),
    { asked: 0, ended: "receipt_unsigned" }
  );
  // A signed receipt changes nothing: without the key the worker cannot check it.
  const real = await run(gate.runAfterYes(order, milk), GATE_CALLER);
  assert.equal(real.ended, "receipt_unsigned");
  assert.deepEqual(placed, []);
});

test("without the receipt key, the harness's way takes an unsigned answer, as before", async () => {
  fresh();
  assert.deepEqual(await unsignedOrder(HARNESS_CALLER, harnessStamp), {
    asked: 1,
    ended: "Success",
  });
});

test("with the receipt key, a forged answer approves neither way", async () => {
  freshSigned();
  assert.deepEqual(await unsignedOrder(GATE_CALLER, gateStamp), {
    asked: 1,
    ended: "receipt_unsigned",
  });
  assert.deepEqual(await unsignedOrder(HARNESS_CALLER, harnessStamp), {
    asked: 1,
    ended: "receipt_unsigned",
  });
  assert.deepEqual(placed, []);
});
