// The spends end to end on web-sessions' own functions (web-sessions/testing), with
// person-approval's stand-in for approval-gate and the stand-in shop behind the site's pages: a
// spend goes only as the request the person approved, once, and nothing reaches the shop without
// their allow or with a body other than what they approved.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";
import type { ApprovedJson } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Answer, SiteRequest } from "web-sessions/testing";

import {
  CHF,
  cancelOrder,
  editOrder,
  Currency,
  Failure,
  placeOrder,
  prepareCheckout,
  previewEdit,
  previewReslot,
  reslotOrder,
  UnexpectedAnswer,
  viewOrder,
} from "../src/contracts.ts";
import { approvedRequest, sendApproved } from "../src/migros/approved.ts";
import { spends } from "../src/migros/routes.ts";
import { site } from "../src/migros/site.ts";
import { webSessions } from "../src/migros/web-sessions.ts";
import { ACCOUNT_SITE } from "../src/route.ts";
import { settings } from "../src/settings.ts";
import { makeShop } from "../stand-in/shop.ts";
import { ACCOUNT, customerToken, defaults, SLOT, TODAY } from "./fixtures.ts";
import { onceConfirmed } from "./unconfirmed.ts";

const SESSION = "s_1";
const fromAgent = { metadata: { __harness_session: SESSION } };
const PLACE = "POST /checkout/public/v1/orders";

/** A spend of this test's own, sending through the helper the worker's four spends use. */
const tryPlace = defineFunction({
  approvalDescribe: "migros::test-place::describe",
  description: "Sends an order through the approved route.",
  error: Schema.Union([NeedsPersonApproval, Failure]),
  id: "migros::test-place",
  input: Schema.Struct({
    account: Schema.String,
    currency: Currency,
    slot: Schema.String,
    total: Schema.Int,
  }),
  onBehalf: "spends",
  output: Schema.Struct({ status: Schema.Int }),
});

type Asked = typeof tryPlace.input.Type;

/** The test's spend, sending the request `build` makes from what the person approved. */
const tryPlaceLive = (build: (asked: Asked) => ApprovedJson) =>
  implement(tryPlace, (asked) =>
    Effect.gen(function* place() {
      const proof = yield* requirePersonApproval(tryPlace);
      const { status } = yield* sendApproved(proof, build(asked));
      return { status };
    })
  );

/** The request as the worker's spends build it. */
const honest = (asked: Asked) =>
  approvedRequest(spends.place(), { ...asked, bound: { slotId: asked.slot } });

/** The shop behind the site's pages: every request answered by the stand-in shop. */
const shopPages = () => {
  const shop = makeShop({ today: TODAY });
  const forward = (r: SiteRequest): Answer => {
    const answer = shop.handle({
      // The stand-in shop knows one account; every signed-in one stands for it.
      account: r.account === undefined ? undefined : ACCOUNT,
      body: r.json,
      host: r.origin === ACCOUNT_SITE ? "account" : "www",
      method: r.method,
      path: r.path,
      query: new URLSearchParams(r.query),
    });
    return {
      headers: answer.headers ?? {},
      json: answer.body ?? null,
      status: answer.status,
    };
  };
  const paths = [
    "GET /authentication/public/v1/api/guest",
    "GET /shopping-list/public/v1/lists/overview",
    "POST /checkout/public/v1/summary",
    PLACE,
    "GET /customer/public/v1/addresses",
    "GET /delivery/public/v1/timeslots",
    "GET /order/public/v1/orders/ord-1",
    "POST /order/public/v1/orders/ord-1/items/preview",
    "PUT /order/public/v1/orders/ord-1/items",
    "PUT /order/public/v1/orders/ord-1/timeslot",
    "POST /order/public/v1/orders/ord-1/cancel",
  ];
  return {
    ...customerToken(),
    ...Object.fromEntries(paths.map((key) => [key, forward])),
  };
};

/** web-sessions serving the site, the worker's functions beside it, calls from the harness. */
const onWebSessions = async <A, E>(
  effect: (gate: GateStandIn) => Effect.Effect<A, E, IIIWorker>,
  build = honest
) => {
  const gate = new GateStandIn();
  const h = await withWebSessions(site, shopPages(), {
    accounts: [ACCOUNT],
    functions: Layer.mergeAll(
      onceConfirmed,
      serve(tryPlaceLive(build), gate.consume)
    ).pipe(
      Layer.provide(webSessions("sent")),
      Layer.provide(settings.of(defaults))
    ),
  });
  try {
    const result = await h.run(effect(gate), { caller: "harness" });
    const requests = h.seen.map((r) => `${r.method} ${r.path}`);
    const sent = h.seen.filter((r) => `${r.method} ${r.path}` === PLACE);
    return { requests, result, sent };
  } finally {
    await h.close();
  }
};

/** What prepare quotes, as place takes it. */
const quoted = call(prepareCheckout, { account: ACCOUNT, slot: SLOT }).pipe(
  Effect.map(({ expires: _, ...quote }) => ({ ...quote, account: ACCOUNT }))
);

test("with the person's allow the order goes once, as the request they approved", async () => {
  const { result, sent } = await onWebSessions((gate) =>
    Effect.gen(function* placing() {
      const quote = yield* quoted;
      gate.allow(placeOrder, quote, SESSION);
      const placed = yield* call(placeOrder, quote, fromAgent);
      return { placed, quote };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { placed, quote } = result.success;
  assert.equal(placed.total, quote.total);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.json, {
    addressId: quote.address?.id,
    expectedTotal: { amount: String(quote.total), currency: CHF },
    shoppingListId: "cart1",
    slotId: SLOT,
  });
});

test("without the person's allow nothing is sent", async () => {
  const { result, sent } = await onWebSessions(() =>
    quoted.pipe(Effect.flatMap((quote) => call(placeOrder, quote, fromAgent)))
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NeedsPersonApproval);
  assert.equal(sent.length, 0);
});

test("a change to an order, a move and a cancel each go once the person allows them", async () => {
  const { requests, result } = await onWebSessions((gate) =>
    Effect.gen(function* changing() {
      const quote = yield* quoted;
      gate.allow(placeOrder, quote, SESSION);
      const { order } = yield* call(placeOrder, quote, fromAgent);
      const changes = [{ product: "100000007", quantity: 1 }];
      const {
        expires: _,
        lines: __,
        was: ___,
        ...edit
      } = yield* call(previewEdit, { account: ACCOUNT, changes, order });
      const edited = { ...edit, account: ACCOUNT };
      gate.allow(editOrder, edited, SESSION);
      yield* call(editOrder, edited, fromAgent);
      const reslot = yield* call(previewReslot, {
        account: ACCOUNT,
        order,
        slot: "d-20990603-18",
      });
      const { expires: _e, was: _w, ...move } = reslot;
      const moved = { ...move, account: ACCOUNT };
      gate.allow(reslotOrder, moved, SESSION);
      yield* call(reslotOrder, moved, fromAgent);
      const { total } = yield* call(viewOrder, { order });
      const cancel = {
        account: ACCOUNT,
        currency: CHF,
        order,
        total,
      };
      gate.allow(cancelOrder, cancel, SESSION);
      return yield* call(cancelOrder, cancel, fromAgent);
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.state, "cancelled");
  const writes = [
    "PUT /order/public/v1/orders/ord-1/items",
    "PUT /order/public/v1/orders/ord-1/timeslot",
    "POST /order/public/v1/orders/ord-1/cancel",
  ];
  assert.deepEqual(
    writes.map((write) => requests.filter((r) => r === write).length),
    [1, 1, 1]
  );
});

const refusedBefore = async (build: (asked: Asked) => ApprovedJson) => {
  const asked = { account: ACCOUNT, currency: CHF, slot: SLOT, total: 4250 };
  const { result, sent } = await onWebSessions((gate) => {
    gate.allow(tryPlace, asked, SESSION);
    return call(tryPlace, asked, fromAgent);
  }, build);
  return { failure: result._tag === "Failure" ? result.failure : result, sent };
};

test("the same spend with a body as approved reaches the shop", async () => {
  const { failure, sent } = await refusedBefore(honest);
  assert.equal(sent.length, 1, String(failure));
});

test("a total other than the approved one is refused before anything is sent", async () => {
  const { failure, sent } = await refusedBefore((asked) => ({
    ...honest(asked),
    body: {
      expectedTotal: { amount: String(asked.total + 100), currency: CHF },
      slotId: asked.slot,
    },
  }));
  assert.ok(failure instanceof UnexpectedAnswer, String(failure));
  assert.match(failure.reason, /does not hold what the person approved/u);
  assert.equal(sent.length, 0);
});

test("a bound fact that is not among the approved arguments is refused before anything is sent", async () => {
  const { failure, sent } = await refusedBefore((asked) =>
    approvedRequest(spends.place(), {
      ...asked,
      bound: { slotId: "d-20990609-18" },
    })
  );
  assert.ok(failure instanceof UnexpectedAnswer, String(failure));
  assert.match(failure.reason, /not among the arguments the person approved/u);
  assert.equal(sent.length, 0);
});
