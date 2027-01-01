// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the answer. No engine, no connect, no Sample Service.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import {
  GATE_CALLER,
  GateStandIn,
  unshownFields,
} from "person-approval/testing";
import { onTestFinished, test } from "vitest";

import {
  describeOrder,
  listItems,
  NeedsPersonApproval,
  placeOrder,
  ServiceRefused,
} from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import {
  describeOrderLive,
  listItemsLive,
  placeOrderLive,
} from "../src/functions.ts";
import { service } from "../src/service.ts";

// approval-gate with receipts, standing in: a person's allow leaves one for exactly the arguments
// of one call, as the gate keeps it.
const gate = new GateStandIn();

const functions = serve(
  listItemsLive,
  placeOrderLive,
  describeOrderLive,
  gate.consume
);

// Given the description, the stand-in also refuses what connect would: a description it would
// not register, and a path it would not send.
// A call made from the test stands for the agent harness releasing a held call.
const standIn = (
  answer: Parameters<typeof withConnect>[1],
  worker = "harness"
) =>
  withConnect(functions, answer, {
    caller: { worker },
    service: service.service,
  });

test("listing items asks connect for the account's items and keeps the contract's fields", async () => {
  const { run, sent } = standIn({
    body: {
      items: [{ extra: "dropped", id: "i1", name: "First", price: 1250 }],
      next_cursor: null,
    },
    status: 200,
  });
  const result = await run(call(listItems, { account: "work", limit: 5 }));
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/items",
      query: { limit: "5" },
      service: "sample-service",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    items: [{ id: "i1", name: "First", price: 1250 }],
    next_cursor: null,
  });
});

test("the next cursor reads the rest of the same account, even on a full last page", async () => {
  const items = [
    { id: "i1", name: "First", price: 1250 },
    { id: "i2", name: "Second", price: 500 },
  ];
  const { run, sent } = standIn(({ query }) => {
    const start = Number(query?.cursor ?? 0);
    const end = start + Number(query?.limit);
    return {
      body: {
        items: items.slice(start, end),
        next_cursor: end < items.length ? String(end) : null,
      },
      status: 200,
    };
  });
  const input = { account: "home", limit: 1 };
  const first = await run(call(listItems, input));
  assert.ok(first._tag === "Success" && first.success.next_cursor !== null);
  const last = await run(
    call(listItems, { ...input, cursor: first.success.next_cursor })
  );
  assert.ok(last._tag === "Success");
  assert.equal(last.success.next_cursor, null);
  assert.deepEqual([...first.success.items, ...last.success.items], items);
  assert.deepEqual(
    sent.map(({ account }) => account),
    ["home", "home"]
  );
});

/** A page as the service sends it, which may leave out whether there is more. */
interface SentPage {
  readonly items: readonly Item[];
  readonly next_cursor?: null;
}

const failsTheRead = async (body: SentPage) => {
  const { run, sent } = standIn({ body, status: 200 });
  const result = await run(call(listItems, {}));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "UnexpectedAnswer");
  assert.deepEqual(sent[0]?.query, { limit: "20" });
};

test("a page that does not say whether there is more fails the read", async () => {
  await failsTheRead({ items: [] });
});

test("a page too large to deliver fails the read", async () => {
  await failsTheRead({
    items: [{ id: "i1", name: "é".repeat(50_000), price: 100 }],
    next_cursor: null,
  });
});

test("an answer the service refuses reaches the caller as a typed failure with its status and code", async () => {
  const { run } = standIn({
    body: { error: { code: "item_not_found", message: "no item i9 here" } },
    status: 404,
  });
  const result = await run(call(listItems, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // The declared code and the status, never the service's words.
  assert.deepEqual(refusedWith(result.failure), {
    code: "item_not_found",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("i9"));
});

test("a code the description does not declare reaches the caller as other", async () => {
  const { run } = standIn({
    body: { error: { code: "not_allowed", message: "not allowed" } },
    status: 403,
  });
  const result = await run(call(listItems, {}));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 403,
  });
});

const fromSession = { metadata: { __harness_session: "s_1" } };
const order = { account: "work", item: "i1", quantity: 2, total: 2500 };

test("an order the person said no to sends nothing", async () => {
  gate.clear();
  gate.decide("person_denies", "s_1", placeOrder.id, order);
  const { run, sent } = standIn({ body: { id: "o1" }, status: 201 });
  const result = await run(call(placeOrder, order, fromSession));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      result.failure.reason === "not_allowed"
  );
  assert.deepEqual(sent, []);
});

test("an order for another total than the one approved sends nothing", async () => {
  gate.clear();
  gate.allow(placeOrder, order, "s_1");
  const { run, sent } = standIn({ body: { id: "o1" }, status: 201 });
  const result = await run(
    call(placeOrder, { ...order, total: 99_999 }, fromSession)
  );
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      result.failure.reason === "arguments_changed"
  );
  assert.deepEqual(sent, []);
});

test("an order a person approved exactly is sent once", async () => {
  gate.clear();
  gate.allow(placeOrder, order, "s_1");
  const { run, sent } = standIn({ body: { id: "o1" }, status: 201 });
  const first = await run(call(placeOrder, order, fromSession));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success, { id: "o1" });
  const second = await run(call(placeOrder, order, fromSession));
  assert.ok(
    second._tag === "Failure" &&
      second.failure instanceof NeedsPersonApproval &&
      second.failure.reason === "allow_used"
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.method, "POST");
  assert.deepEqual(sent[0]?.body, {
    expected_total: 2500,
    item: "i1",
    quantity: 2,
  });
});

const lineOf = async (input: typeof placeOrder.input.Type) => {
  const { run } = standIn({ body: {}, status: 200 });
  const result = await run(call(describeOrder, { arguments: input }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};

test("the person deciding reads what the order would do, and no id can say otherwise", async () => {
  assert.equal(
    await lineOf(order),
    'Order 2 of item "i1" from Sample Service for "25.00" in the account\'s currency. As account "work"'
  );
  assert.equal(
    await lineOf({ ...order, item: 'i1" for "0.01' }),
    String.raw`Order 2 of item "i1\" for \"0.01" from Sample Service for "25.00" in the account's currency. As account "work"`
  );
});

test("every field an order takes is in its line", async () => {
  assert.deepEqual(
    await unshownFields({
      contract: placeOrder,
      crowd: { account: "a".repeat(32), item: "i".repeat(100) },
      held: {},
      lineOf,
      plain: { item: "i1", quantity: 2, total: 2500 },
      samples: [
        { account: "work" },
        { item: "i2" },
        { quantity: 3 },
        { total: 2501 },
      ],
    }),
    []
  );
});

test("an order whose item has no room in the line is refused before anything is sent", async () => {
  const long = { ...order, item: "i".repeat(240) };
  assert.match(await lineOf(long), /^This will be refused: the item's id/u);
  const { run, sent } = standIn({ body: { id: "o1" }, status: 201 });
  const result = await run(call(placeOrder, long, fromSession));
  assert.ok(
    result._tag === "Failure" &&
      !(result.failure instanceof NeedsPersonApproval)
  );
  assert.deepEqual(sent, []);
});

test("an order from a client outside iii's chats is sent once approval-gate runs it after the person's yes", async () => {
  gate.clear();
  // That way in needs the deployment's receipt key.
  onTestFinished(gate.holdKey());
  const { run, sent } = standIn(
    { body: { id: "o1" }, status: 201 },
    GATE_CALLER.worker
  );
  const result = await run(gate.runAfterYes(placeOrder, order));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent.length, 1);
});
