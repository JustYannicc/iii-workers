// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the answer. No engine, no connect, no Sample Service.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import {
  describeOrder,
  listItems,
  NeedsPersonApproval,
  placeOrder,
  ServiceRefused,
} from "../src/contracts.ts";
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
const standIn = (answer: Parameters<typeof withConnect>[1]) =>
  withConnect(functions, answer, {
    caller: { worker: "harness" },
    service: service.service,
  });

await test("listing items asks connect for the account's items and keeps the contract's fields", async () => {
  const { run, sent } = standIn({
    body: {
      items: [{ extra: "dropped", id: "i1", name: "First", price: 1250 }],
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
  });
});

await test("an answer the service refuses reaches the caller as a typed failure with its reason", async () => {
  const { run } = standIn({
    body: { error: "not allowed" },
    status: 403,
  });
  const result = await run(call(listItems, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Sample Service answered HTTP 403: not allowed"
  );
});

const fromSession = { metadata: { __harness_session: "s_1" } };
const order = { account: "work", item: "i1", quantity: 2, total: 2500 };

await test("an order the person said no to sends nothing", async () => {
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

await test("an order for another total than the one approved sends nothing", async () => {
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

await test("an order a person approved exactly is sent once", async () => {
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

await test("the person deciding reads what the order would do", async () => {
  const { run } = standIn({ body: {}, status: 200 });
  const result = await run(call(describeOrder, { arguments: order }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    summary: "Order 2 of item i1 from Sample Service, account work, for 25.00",
  });
});
