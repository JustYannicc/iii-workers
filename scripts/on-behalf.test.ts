import assert from "node:assert/strict";
import { test } from "node:test";

import { onBehalfProblems } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";

const fn = (fields: Partial<ActsFor> = {}): ActsFor => ({
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  id: "shop::orders::place",
  name: "placeOrder",
  describes: true,
  onBehalf: "spends",
  ...fields,
});

await test("a spending function that asks for the person's approval passes", () => {
  assert.deepEqual(
    onBehalfProblems([fn()], "yield* requirePersonApproval(placeOrder);"),
    []
  );
  // A quote store's spend, by the contract or its id, across lines.
  assert.deepEqual(
    onBehalfProblems([fn()], "yield* spend(\n  placeOrder.id,\n  input"),
    []
  );
});

await test("a spending function that never asks, or cannot fail for it, is named", () => {
  const [missing] = onBehalfProblems([fn()], "yield* send(order);");
  assert.match(
    missing ?? "",
    /no handler calls requirePersonApproval\(placeOrder\)/u
  );
  const [failure] = onBehalfProblems(
    [fn({ errors: "{}" })],
    "yield* requirePersonApproval(placeOrder);"
  );
  assert.match(failure ?? "", /NeedsPersonApproval is not among its failures/u);
  // Another contract's approval does not count for this one.
  assert.equal(
    onBehalfProblems([fn()], "yield* requirePersonApproval(placeOrderAgain);")
      .length,
    1
  );
});

await test("a spend without a describe line is named", () => {
  const [missing] = onBehalfProblems(
    [fn({ describes: false })],
    "yield* requirePersonApproval(placeOrder);"
  );
  assert.match(missing ?? "", /names no describe function/u);
});

await test("a message to the person themselves takes the recipient from thePerson, in its own handler", () => {
  const remind = fn({
    errors: "{}",
    name: "remind",
    onBehalf: "sends_to_person",
  });
  assert.deepEqual(
    onBehalfProblems(
      [remind],
      "export const remindLive = implement(remind, () => thePerson({ service }));"
    ),
    []
  );
  // thePerson somewhere else in the worker does not count for this function.
  assert.equal(
    onBehalfProblems(
      [remind],
      "export const remindLive = implement(remind, () => send(input.to));\nexport const otherLive = implement(other, () => thePerson({ service }));"
    ).length,
    1
  );
  assert.match(
    onBehalfProblems([remind], "send(input.to)")[0] ?? "",
    /thePerson/u
  );
});

await test("a function that asks for approval without the mark is named", () => {
  const [unmarked] = onBehalfProblems(
    [fn({ onBehalf: undefined })],
    "yield* requirePersonApproval(placeOrder);"
  );
  assert.match(unmarked ?? "", /is not marked/u);
  assert.deepEqual(onBehalfProblems([fn({ onBehalf: undefined })], ""), []);
});
