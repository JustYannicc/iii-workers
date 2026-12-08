// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the answer. No engine, no connect, no Sample Service.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import { listItems, ServiceRefused } from "../src/contracts.ts";
import { listItemsLive } from "../src/functions.ts";
import { service } from "../src/service.ts";

const functions = serve(listItemsLive);

// Given the description, the stand-in also refuses what connect would: a description it would
// not register, and a path it would not send.
const standIn = (answer: Parameters<typeof withConnect>[1]) =>
  withConnect(functions, answer, { service: service.service });

await test("listing items asks connect for the account's items and keeps the contract's fields", async () => {
  const { run, sent } = standIn({
    body: { items: [{ extra: "dropped", id: "i1", name: "First" }] },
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
  assert.deepEqual(result.success, { items: [{ id: "i1", name: "First" }] });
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
