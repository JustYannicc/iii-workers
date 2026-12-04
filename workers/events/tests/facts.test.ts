import assert from "node:assert/strict";
import { test } from "node:test";

import { factsOf, fieldMatcher, withoutFields } from "../src/facts.ts";

await test("an event is found by every leaf, a list by each of its items", () => {
  const facts = factsOf({
    order: { id: 1042, paid: true, tags: ["gift", "rush"] },
    steps: [
      { ms: 3, step: "fetch" },
      { ms: 9, step: "parse" },
    ],
  });
  assert.deepEqual(facts, [
    { field: "order.id", value: 1042 },
    { field: "order.paid", value: "true" },
    { field: "order.tags", value: "gift" },
    { field: "order.tags", value: "rush" },
    { field: "steps.ms", value: 3 },
    { field: "steps.step", value: "fetch" },
    { field: "steps.ms", value: 9 },
    { field: "steps.step", value: "parse" },
  ]);
});

await test("empty text, null, the event's time and its duration text are not facts; a repeat is one", () => {
  const facts = factsOf({
    duration: "4ms",
    durationMs: 4,
    note: "",
    nothing: null,
    tags: ["a", "a"],
    timestamp: "2026-12-04T12:00:00.000Z",
  });
  assert.deepEqual(facts, [
    { field: "durationMs", value: 4 },
    { field: "tags", value: "a" },
  ]);
});

await test("a long value is a fact by its first 256 characters", () => {
  const [fact] = factsOf({ link: `https://example.com/${"x".repeat(400)}` });
  assert.equal(String(fact?.value).length, 256);
});

await test("a field pattern matches a whole path, * any run of characters, case ignored", () => {
  const matches = fieldMatcher(["*password*", "*token", "user.email"]);
  for (const field of [
    "password",
    "user.Password",
    "db.passwordHash",
    "token",
    "auth.access_token",
    "refreshToken",
    "user.email",
  ]) {
    assert.equal(matches(field), true, field);
  }
  for (const field of ["usage.tokens", "user.emails", "customer.user.email"]) {
    assert.equal(matches(field), false, field);
  }
  assert.equal(fieldMatcher([])("anything"), false);
  assert.equal(fieldMatcher(["a.b"])("aXb"), false);
});

await test("never-stored fields leave with everything under them, also inside lists", () => {
  const event = {
    accounts: [{ name: "ada", token: "t-1" }],
    order: { id: 7 },
    user: { name: "Ada", password: { hash: "h", salt: "s" } },
  };
  const { event: kept, removed } = withoutFields(
    event,
    fieldMatcher(["*password*", "*token"])
  );
  assert.deepEqual(kept, {
    accounts: [{ name: "ada" }],
    order: { id: 7 },
    user: { name: "Ada" },
  });
  assert.deepEqual(removed, ["accounts.token", "user.password"]);
  // The original is untouched.
  assert.equal(event.user.password.hash, "h");
});
