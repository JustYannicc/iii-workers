import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, Recognition } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  consumeReceipt,
  describeContract,
  describeId,
  implementDescription,
  NeedsPersonApproval,
  requirePersonApproval,
  shownInFull,
} from "../src/index.ts";
import type { Reason } from "../src/index.ts";
import { cutName, firstShown, inRoom } from "../src/line.ts";
import {
  argumentsDigest,
  canonicalJson,
  engineInfo,
  GateStandIn,
} from "../src/testing.ts";

// A function that spends money, served beside a stand-in for approval-gate with receipts.
const order = defineFunction({
  approvalDescribe: "shop::order::place::describe",
  description: "Places an order.",
  error: NeedsPersonApproval,
  id: "shop::order::place",
  input: Schema.Struct({ item: Schema.String, quantity: Schema.Int }),
  onBehalf: "spends",
  output: Schema.Struct({ placed: Schema.Boolean }),
});

const placed: string[] = [];
const orderLive = implement(order, (input) =>
  Effect.gen(function* placeOrder() {
    yield* requirePersonApproval(order);
    placed.push(`${input.quantity} ${input.item}`);
    return { placed: true };
  })
);

const gate = new GateStandIn();
const describeOrder = describeContract(order);
const describeOrderLive = implementDescription(
  describeOrder,
  ({ item, quantity }: { item: string; quantity: number }) =>
    `Order ${quantity} × ${item}`
);

/** Which approval-gate runs: one with receipts, one without (stock), or none. */
type Gate = "receipts" | "stock" | "none";

// Calls made from the test come from the agent harness releasing a held call, unless the test
// names another caller.
const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  {
    caller = "harness",
    deployed = "receipts",
    recognised = "recognised",
  }: { caller?: string; deployed?: Gate; recognised?: Recognition } = {}
) => {
  const served = {
    none: serve(orderLive, describeOrderLive, engineInfo(false)),
    receipts: serve(
      orderLive,
      describeOrderLive,
      gate.consume,
      engineInfo(true)
    ),
    stock: serve(orderLive, describeOrderLive, engineInfo(true)),
  }[deployed];
  return await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        served.pipe(
          Layer.provideMerge(
            testLayer({ caller: { recognised, worker: caller } })
          )
        )
      )
    )
  );
};

const fromSession = { metadata: { __harness_session: "s_1" } };
const milk = { item: "milk", quantity: 2 };

const reasonOf = (result: {
  _tag: string;
  failure?: unknown;
}): Reason | undefined =>
  result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    ? result.failure.reason
    : undefined;

const fresh = () => {
  gate.clear();
  placed.length = 0;
};

test("the stand-in's digest is the gate's, by the gate's own test vectors", () => {
  assert.equal(canonicalJson({ a: [1, 2], b: 1 }), '{"a":[1,2],"b":1}');
  assert.equal(
    argumentsDigest({}),
    "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
  );
  assert.equal(
    canonicalJson({ a: 's p"ace', z: { x: null, y: true } }),
    '{"a":"s p\\"ace","z":{"x":null,"y":true}}'
  );
  assert.equal(canonicalJson(-0), "0");
  assert.equal(canonicalJson(-3), "-3");
  assert.equal(canonicalJson(1.5), "1.5");
  assert.equal(canonicalJson(9_007_199_254_740_992), "9007199254740992");
  assert.equal(canonicalJson(1e300), "1e+300");
  assert.equal(
    canonicalJson({ b: 1, B: 2, é: 3, a: 4 }),
    '{"B":2,"a":4,"b":1,"é":3}'
  );
  assert.equal(
    argumentsDigest({ amount: 10, to: "a" }),
    argumentsDigest({ _caller_worker_id: "w", amount: 10, to: "a" })
  );
  assert.notEqual(
    argumentsDigest({ x: { _caller_worker_id: "w" } }),
    argumentsDigest({ x: {} })
  );
});

// Every way the gate decides a call other than a person's allow leaves no receipt: a person's
// deny too, which the gate's answer cannot tell from a hold.
for (const mode of [
  "hold",
  "person_denies",
  "allow_rule",
  "grant",
  "full",
] as const) {
  test(`a call the gate decided by ${mode} has no receipt, and is refused as not_allowed`, async () => {
    fresh();
    gate.decide(mode, "s_1", order.id, milk);
    const result = await run(call(order, milk, fromSession));
    assert.equal(reasonOf(result), "not_allowed", JSON.stringify(result));
    assert.deepEqual(placed, []);
  });
}

test("a person's allow for exactly these arguments lets the call run, once", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const first = await run(call(order, milk, fromSession));
  assert.ok(first._tag === "Success", JSON.stringify(first));
  const second = await run(call(order, milk, fromSession));
  assert.equal(reasonOf(second), "allow_used");
  assert.deepEqual(placed, ["2 milk"]);
});

test("the allow holds whatever order the arguments' keys arrive in", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, { quantity: 2, item: "milk" });
  const result = await run(call(order, milk, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("arguments changed since the approval are refused, and the gate is asked about the changed ones", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const result = await run(
    call(order, { item: "milk", quantity: 20 }, fromSession)
  );
  assert.equal(reasonOf(result), "arguments_changed");
  assert.deepEqual(gate.asked.at(-1), { item: "milk", quantity: 20 });
  assert.deepEqual(placed, []);
});

test("an allow in another session is no allow here", async () => {
  fresh();
  gate.decide("person_allows", "s_2", order.id, milk);
  const result = await run(call(order, milk, fromSession));
  assert.equal(reasonOf(result), "not_allowed");
});

test("a pending record forged in the state worker approves nothing: only the gate's own receipt counts", async () => {
  fresh();
  const result = await run(
    Effect.gen(function* forged() {
      // What another worker on the engine can write: a record that says a person allowed it.
      yield* call(stateSet, {
        key: "s_1/c_1",
        scope: "approval_pending",
        value: {
          approved: true,
          arguments_excerpt: milk,
          decision: { outcome: "allow" },
          function_call_id: "c_1",
          function_id: order.id,
          kind: "function",
          session_id: "s_1",
          turn_id: "t_1",
        },
      });
      return yield* call(order, milk, fromSession);
    })
  );
  assert.equal(reasonOf(result), "not_allowed");
  assert.deepEqual(placed, []);
});

// A field whose wire form differs from its decoded form: the gate held the wire form.
const transfer = defineFunction({
  description: "Pays someone.",
  error: NeedsPersonApproval,
  id: "bank::transfer",
  input: Schema.Struct({ amount: Schema.FiniteFromString, to: Schema.String }),
  onBehalf: "spends",
  output: Schema.Struct({ sent: Schema.Boolean }),
});
const transferLive = implement(transfer, () =>
  Effect.gen(function* pay() {
    yield* requirePersonApproval(transfer);
    return { sent: true };
  })
);

test("the gate is asked about the arguments as they arrived, not as the contract decoded them", async () => {
  fresh();
  gate.decide("person_allows", "s_1", transfer.id, {
    amount: "12.5",
    to: "ada",
  });
  const result = await Effect.runPromise(
    Effect.result(
      call(transfer, { amount: 12.5, to: "ada" }, fromSession)
    ).pipe(
      Effect.provide(
        serve(transferLive, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(gate.asked, [{ amount: "12.5", to: "ada" }]);
});

test("another worker that copies the harness's session stamp is refused without asking the gate", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const result = await run(call(order, milk, fromSession), { caller: "shop" });
  assert.equal(reasonOf(result), "not_through_harness");
  assert.deepEqual(gate.asked, []);
  assert.equal(gate.size, 1);
});

test("a caller the engine does not have as the harness here is refused, and one it does not answer for may try again", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const elsewhere = await run(call(order, milk, fromSession), {
    recognised: "elsewhere",
  });
  assert.equal(reasonOf(elsewhere), "not_through_harness");
  const unanswered = await run(call(order, milk, fromSession), {
    recognised: "unanswered",
  });
  assert.equal(reasonOf(unanswered), "caller_unnamed");
  assert.deepEqual(gate.asked, []);
  assert.equal(gate.size, 1);
});

test("a call with the harness's session stamp but no caller name is refused as unnamed", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const result = await Effect.runPromise(
    Effect.result(call(order, milk, fromSession)).pipe(
      Effect.provide(
        serve(
          orderLive,
          describeOrderLive,
          gate.consume,
          engineInfo(true)
        ).pipe(Layer.provideMerge(testLayer()))
      )
    )
  );
  assert.equal(reasonOf(result), "caller_unnamed");
  assert.deepEqual(gate.asked, []);
});

test("a call from outside the agent harness is refused without asking the gate", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  const result = await run(call(order, milk));
  assert.equal(reasonOf(result), "not_through_harness");
  assert.deepEqual(gate.asked, []);
});

test("a call the gate's card could not show whole is refused before its receipt is taken", async () => {
  for (const item of ["x".repeat(257), "é".repeat(300)]) {
    fresh();
    const long = { item, quantity: 2 };
    gate.decide("person_allows", "s_1", order.id, long);
    // oxlint-disable-next-line no-await-in-loop -- the cases share the stand-in, so they run one at a time.
    const result = await run(call(order, long, fromSession));
    assert.equal(reasonOf(result), "not_shown_in_full");
    assert.equal(gate.size, 1, "the receipt is still there");
    assert.deepEqual(placed, []);
  }
  // Exactly the card's limit is shown whole.
  fresh();
  const fits = { item: "x".repeat(256), quantity: 2 };
  gate.decide("person_allows", "s_1", order.id, fits);
  const fitted = await run(call(order, fits, fromSession));
  assert.ok(fitted._tag === "Success");
});

test("a call whose line fitted until all in it was written out needs a person who was shown it whole", async () => {
  // Exactly as long as a line may be; one that nobody sees takes six in place of one.
  const fits = { item: `${"x".repeat(245)}y`, quantity: 2 };
  const grown = { item: `${"x".repeat(245)}\u3164`, quantity: 2 };
  fresh();
  gate.decide("person_allows", "s_1", order.id, fits);
  const fitted = await run(call(order, fits, fromSession));
  assert.ok(fitted._tag === "Success");
  fresh();
  gate.decide("person_allows", "s_1", order.id, grown);
  const result = await run(call(order, grown, fromSession));
  assert.equal(reasonOf(result), "not_shown_in_full");
  assert.deepEqual(placed, []);
});

test("a call for whose line there is no room needs a person who was shown it whole, however its worker says it", async () => {
  const board = defineFunction({
    approvalDescribe: "shop::board::move::describe",
    description: "Moves a board.",
    error: NeedsPersonApproval,
    id: "shop::board::move",
    input: Schema.Struct({ from: Schema.String, to: Schema.String }),
    onBehalf: "sends",
    output: Schema.Struct({}),
  });
  const moveLive = implement(board, () =>
    requirePersonApproval(board).pipe(Effect.as({}))
  );
  const describeLive = implementDescription(
    describeContract(board),
    ({ from, to }: { from: string; to: string }) =>
      firstShown([
        {
          lengths: [60, 10],
          says: (most) =>
            `Move ${"a board ".repeat(25)}${inRoom(cutName(from), { most, words: 0 })} to ${inRoom(cutName(to), { most, words: 0 })}`,
        },
      ])
  );
  const family =
    "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} at home";
  const reasons = await Promise.all(
    [
      { from: "Home", to: "Work" },
      { from: family, to: family },
    ].map(async (input) => {
      const own = new GateStandIn();
      own.decide("person_allows", "s_1", board.id, input);
      return reasonOf(
        await Effect.runPromise(
          Effect.result(call(board, input, fromSession)).pipe(
            Effect.provide(
              serve(moveLive, describeLive, own.consume, engineInfo(true)).pipe(
                Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
              )
            )
          )
        )
      );
    })
  );
  assert.deepEqual(reasons, [undefined, "not_shown_in_full"]);
});

test("what the card hides or collapses is not shown in full", () => {
  assert.equal(shownInFull({ to: "a", amount: 10 }), true);
  assert.equal(shownInFull({ note: { api_token: "t" } }), false);
  assert.equal(shownInFull({ Password: "p" }), false);
  assert.equal(shownInFull({ skip_auth: true }), false);
  // Containers at depth 0 to 63 are shown; one at depth 64 is collapsed.
  let deep: unknown = "x";
  for (let i = 0; i < 64; i += 1) {
    deep = [deep];
  }
  assert.equal(shownInFull(deep), true);
  assert.equal(shownInFull([deep]), false);
  assert.equal(shownInFull({ _caller_worker_id: "w", a: 1 }), true);
  // The gate leaves the engine's stamp out at the top level only: a nested one is on the card.
  assert.equal(
    shownInFull({ _caller_worker_id: "x".repeat(5000), a: 1 }),
    true
  );
  assert.equal(
    shownInFull({ meta: { _caller_worker_id: "x".repeat(5000) } }),
    false
  );
  // Code points, not UTF-16 units: a character outside the basic plane counts once.
  assert.equal(shownInFull("\u{1D11E}".repeat(256)), true);
  assert.equal(shownInFull("\u{1D11E}".repeat(257)), false);
});

test("a stock gate and no gate are told apart", async () => {
  fresh();
  const stock = await run(call(order, milk, fromSession), {
    deployed: "stock",
  });
  assert.equal(reasonOf(stock), "gate_without_receipts");
  const none = await run(call(order, milk, fromSession), { deployed: "none" });
  assert.equal(reasonOf(none), "no_gate");
  assert.ok(
    none._tag === "Failure" && !none.failure.message.includes("keeps no")
  );
  assert.deepEqual(placed, []);
});

/** A call of `order` whose gate answer fails with `code` instead of arriving. */
const refusedWith = async (code: "TIMEOUT" | "unavailable") =>
  await Effect.runPromise(
    Effect.result(call(order, milk, fromSession)).pipe(
      Effect.provide(
        serve(orderLive, gate.consume).pipe(
          Layer.provideMerge(
            testLayer({
              caller: { worker: "harness" },
              intercept: (made, proceed) =>
                made.functionId === consumeReceipt.id
                  ? Effect.fail(
                      new CallFailed({
                        code,
                        functionId: made.functionId,
                        message: "stand-in",
                      })
                    )
                  : proceed,
            })
          )
        )
      )
    )
  );

test("a gate that times out or fails is gate_unavailable, and spends nothing", async () => {
  fresh();
  gate.decide("person_allows", "s_1", order.id, milk);
  for (const result of await Promise.all([
    refusedWith("TIMEOUT"),
    refusedWith("unavailable"),
  ])) {
    assert.equal(reasonOf(result), "gate_unavailable", JSON.stringify(result));
  }
  assert.deepEqual(placed, []);
  assert.equal(gate.size, 1);
});

test("the describe function says what the call would do, and the contract names it", async () => {
  assert.equal(describeId(order), "shop::order::place::describe");
  assert.equal(order.approvalDescribe, describeId(order));
  assert.equal(order.onBehalf, "spends");
  const result = await run(call(describeOrder, { arguments: milk }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { summary: "Order 2 × milk" });
});

test("a handler that names another function's contract fails, and spends nothing", async () => {
  fresh();
  gate.decide("person_allows", "s_1", transfer.id, milk);
  const mixedUp = implement(order, () =>
    Effect.gen(function* copiedByMistake() {
      yield* requirePersonApproval(transfer);
      return { placed: true };
    })
  );
  const result = await Effect.runPromise(
    Effect.result(call(order, milk, fromSession)).pipe(
      Effect.provide(
        serve(mixedUp, gate.consume).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.equal(gate.size, 1);
});

test("the refusal says what a function does in the person's name", async () => {
  const says = {
    acts_physically: /acts in the physical world on a person's behalf/u,
    deletes_for_good: /deletes something of a person's for good/u,
    sends: /sends on a person's behalf/u,
    spends: /spends on a person's behalf/u,
  } as const;
  const messages = await Promise.all(
    (["acts_physically", "deletes_for_good", "sends", "spends"] as const).map(
      async (onBehalf) => {
        const asks = defineFunction({ ...order, onBehalf });
        const result = await Effect.runPromise(
          call(asks, { item: "tea", quantity: 1 }).pipe(
            Effect.result,
            Effect.provide(
              serve(
                implement(asks, () =>
                  requirePersonApproval(asks).pipe(Effect.as({ placed: true }))
                )
              ).pipe(Layer.provideMerge(testLayer()))
            )
          )
        );
        assert.ok(
          result._tag === "Failure" &&
            result.failure instanceof NeedsPersonApproval
        );
        return [onBehalf, result.failure.message] as const;
      }
    )
  );
  for (const [onBehalf, message] of messages) {
    assert.match(message, says[onBehalf]);
  }
});
