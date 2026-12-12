// A service worker's spend through the kit, end to end: person-approval's own requirePersonApproval
// against its stand-in for approval-gate, the proof it hands back taken by approvedWrite, and the
// write run on the stand-in shop. No approval, no proof, no write; a copy of a proof is no proof;
// the page shows only what the person approved.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { engineInfo, GateStandIn } from "person-approval/testing";

import { approvedIntent } from "../src/approval.ts";
import { register, signIn } from "../src/contracts.ts";
import { defineSite } from "../src/site.ts";
import type { Step } from "../src/site.ts";
import { asWorker, harness } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

const site = await startStandIn();
const shop = defineSite(describeStandIn(site.origin));
const vault = { SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const account = "personal";
const session = { metadata: { __harness_session: "s_1" } };

const checkouts = () =>
  site.requests.filter((r) => r === "GET /checkout").length;

const steps: readonly Step[] = [
  { do: "go", path: "/cart" },
  {
    as: "order",
    do: "preview",
    each: ".cart-item",
    fields: { name: { css: ".name" }, price: { css: ".price" } },
  },
  {
    as: "pays",
    do: "preview",
    fields: {
      amount: { css: ".total" },
      currency: { attr: "data-currency", css: ".total" },
    },
    total: { amount: "amount", currency: "currency" },
  },
  { commits: true, do: "click", target: { text: "Checkout" } },
];

const Order = Schema.Struct({
  currency: Schema.String,
  items: Schema.Array(
    Schema.Struct({ name: Schema.String, price: Schema.String })
  ),
  total: Schema.String,
});
const cart = {
  currency: "USD",
  items: [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ],
  total: "4.80",
};
const wordsFor = (o: typeof Order.Type) =>
  `Order ${o.items.map((i) => i.name).join(" and ")} for ${o.currency} ${o.total}`;

/** What the spend function answers: how its write ended, as a tag. */
const Ended = Schema.Struct({ ended: Schema.String });

/** The shop's spending function, as a service worker writes it. */
const placeOrder = defineFunction({
  approvalDescribe: "stand-in-shop::orders::place::describe",
  description: "Places the cart's order.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::orders::place",
  input: Order,
  onBehalf: "spends",
  output: Ended,
});

/** The same, but it hands approvedWrite a copy of its proof. */
const placeWithCopy = defineFunction({
  approvalDescribe: "stand-in-shop::orders::copy::describe",
  description: "Places the cart's order from a copy of its approval.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::orders::copy",
  input: Order,
  onBehalf: "spends",
  output: Ended,
});

/** The write from the proof, run, and how it ended. */
const writeFrom = (
  proof: Parameters<typeof shop.approvedWrite>[0],
  order: typeof Order.Type
) =>
  shop
    .approvedWrite(proof, {
      account,
      shows: {
        order: order.items.map((i) => ({ name: i.name, price: i.price })),
        pays: { amount: order.total, currency: order.currency },
      },
      steps,
      write: wordsFor(order),
    })
    .pipe(
      Effect.flatMap((intent) => shop.run({ account, intent, steps })),
      Effect.result,
      Effect.map((r) => ({
        ended: r._tag === "Success" ? "ok" : r.failure._tag,
      }))
    );

const placeOrderLive = implement(placeOrder, (order) =>
  Effect.gen(function* place() {
    const proof = yield* requirePersonApproval(placeOrder);
    return yield* writeFrom(proof, order);
  })
);

const placeWithCopyLive = implement(placeWithCopy, (order) =>
  Effect.gen(function* place() {
    const proof = yield* requirePersonApproval(placeWithCopy);
    return yield* writeFrom({ ...proof }, order);
  })
);

/** The same order on web-sessions' old write path, as audible, linkedin and luma write it still. */
const placeOldPath = defineFunction({
  approvalDescribe: "stand-in-shop::orders::old::describe",
  description: "Places the cart's order on the old write path.",
  error: NeedsPersonApproval,
  id: "stand-in-shop::orders::old",
  input: Order,
  onBehalf: "spends",
  output: Ended,
});

/** The old path's steps: a preview before the first step that acts, and no commit marked. */
const oldSteps: readonly Step[] = [
  { do: "go", path: "/cart" },
  {
    as: "order",
    do: "preview",
    each: ".cart-item",
    fields: { name: { css: ".name" }, price: { css: ".price" } },
  },
  { do: "click", target: { text: "Checkout" } },
];

/** Its preview run: stops at the preview and hands back the digests. */
const oldPreview = (order: typeof Order.Type) =>
  shop.run({
    account,
    intent: { legacy: true, write: wordsFor(order) },
    steps: oldSteps,
  });

const ended = <A, E extends { readonly _tag: string }, R>(
  run: Effect.Effect<A, E, R>
) =>
  run.pipe(
    Effect.result,
    Effect.map((r) => ({
      ended: r._tag === "Success" ? "ok" : r.failure._tag,
    }))
  );

const placeOldPathLive = implement(placeOldPath, (order) =>
  Effect.gen(function* place() {
    const proof = yield* requirePersonApproval(placeOldPath);
    const { previews } = yield* oldPreview(order).pipe(Effect.orDie);
    return yield* ended(
      shop.run({
        account,
        intent: {
          approved: previews ?? {},
          legacy: true,
          proof,
          write: wordsFor(order),
        },
        steps: oldSteps,
      })
    );
  })
);

/** One engine: web-sessions, the gate stand-in and the shop's functions; calls from the harness. */
const engine = (gate: GateStandIn) =>
  harness({
    caller: "harness",
    functions: serve(
      placeOrderLive,
      placeWithCopyLive,
      placeOldPathLive,
      gate.consume,
      engineInfo(true)
    ),
    vault,
  });

/** Signs the account in as the shop, then makes `spend` as the harness releasing a held call. */
const spendAs = async <A, E>(
  gate: GateStandIn,
  spend: Effect.Effect<A, E, IIIWorker>
) => {
  const h = engine(gate);
  return await Effect.runPromise(
    Effect.gen(function* flow() {
      yield* asWorker(
        Effect.gen(function* setUp() {
          yield* call(register, shop.site);
          yield* call(signIn, { account, login, site: shop.site.id });
        })
      );
      const before = checkouts();
      const answer = yield* Effect.result(spend);
      return { answer, clicked: checkouts() - before };
    }).pipe(Effect.provide(h.worker))
  );
};

await test("a person's allow gives the spend a proof, and the write it builds goes up to the bank", async () => {
  const gate = new GateStandIn();
  gate.allow(placeOrder, cart, "s_1");
  const { answer, clicked } = await spendAs(
    gate,
    call(placeOrder, cart, session)
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  // The stand-in's bank asks the person to confirm, as payments do: the click went once.
  assert.deepEqual(
    { ended: answer.success.ended, clicked },
    { clicked: 1, ended: "NeedsPerson" }
  );
});

await test("without the person's allow there is no proof, and nothing is clicked", async () => {
  const gate = new GateStandIn();
  const { answer, clicked } = await spendAs(
    gate,
    call(placeOrder, cart, session)
  );
  assert.ok(answer._tag === "Failure", JSON.stringify(answer));
  assert.equal(answer.failure._tag, "NeedsPersonApproval");
  assert.equal(clicked, 0);
});

await test("a copy of a proof is no proof: the write is refused and nothing is clicked", async () => {
  const gate = new GateStandIn();
  gate.allow(placeWithCopy, cart, "s_1");
  const { answer, clicked } = await spendAs(
    gate,
    call(placeWithCopy, cart, session)
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(
    { ended: answer.success.ended, clicked },
    { clicked: 0, ended: "NotAllowed" }
  );
});

await test("the page must show only what the person approved: a fact from elsewhere is refused", async () => {
  const result = await Effect.runPromise(
    Effect.result(
      approvedIntent(
        shop.site.id,
        {
          arguments: cart,
          contract: { id: placeOrder.id, onBehalf: "spends" },
          decidedAt: undefined,
        },
        {
          account,
          shows: {
            order: cart.items,
            pays: { amount: "4.80", currency: "EUR" },
          },
          steps,
          write: wordsFor(cart),
        }
      )
    )
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

await test("the old path still takes a person's allow: the proof its handler asked for goes up to the bank", async () => {
  const gate = new GateStandIn();
  gate.allow(placeOldPath, cart, "s_1");
  const { answer, clicked } = await spendAs(
    gate,
    call(placeOldPath, cart, session)
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(
    { ended: answer.success.ended, clicked },
    { clicked: 1, ended: "NeedsPerson" }
  );
});

await test("an old-path write that acts without the proof its handler asked for is refused before web-sessions runs it", async () => {
  const { answer, clicked } = await spendAs(
    new GateStandIn(),
    asWorker(
      Effect.gen(function* oldWithout() {
        const { previews } = yield* oldPreview(cart);
        return yield* ended(
          shop.run({
            account,
            intent: {
              approved: previews ?? {},
              legacy: true,
              write: wordsFor(cart),
            },
            steps: oldSteps,
          })
        );
      })
    )
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(
    { ended: answer.success.ended, clicked },
    { clicked: 0, ended: "NotAllowed" }
  );
});

await site.close();
