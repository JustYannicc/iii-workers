// Connect's own form is a POST whose Origin is exactly connect's public address, and its fields are
// the query with the posted body over it.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { formOf, postedHere } from "../src/own-form.ts";

const BASE = "https://connect.example.com";

test("only a POST with connect's exact Origin is its own form", () => {
  const origin = "https://connect.example.com";
  assert.equal(postedHere({ headers: { origin }, method: "POST" }, BASE), true);
  assert.equal(
    postedHere(
      { headers: { origin, "sec-fetch-site": "same-origin" }, method: "POST" },
      BASE
    ),
    true
  );
  assert.equal(postedHere({ headers: { origin }, method: "GET" }, BASE), false);
  assert.equal(
    postedHere(
      { headers: { "sec-fetch-site": "same-origin" }, method: "POST" },
      BASE
    ),
    false,
    "fetch metadata without an Origin"
  );
  assert.equal(
    postedHere({ headers: { origin: "null" }, method: "POST" }, BASE),
    false
  );
  assert.equal(
    postedHere(
      {
        headers: { origin: "https://connect.example.com:8443" },
        method: "POST",
      },
      BASE
    ),
    false
  );
  assert.equal(
    postedHere(
      { headers: { origin, "sec-fetch-site": "cross-site" }, method: "POST" },
      BASE
    ),
    false
  );
});

/** A body as the http worker hands one over: a stream read once, as text. */
const bodyOf = (text: string) => ({
  text: async () => {
    await Promise.resolve();
    return text;
  },
});

const posted = async (text: string) =>
  await Effect.runPromise(
    formOf({
      headers: { "content-length": String(text.length) },
      method: "POST",
      query_params: { account: "main", service: "notes" },
      request_body: bodyOf(text),
    })
  );

test("a posted body's fields win over the query's, and a body too long to be the form adds nothing", async () => {
  assert.deepEqual(await posted("account=work&on=notes-tasks"), {
    account: "work",
    on: "notes-tasks",
    service: "notes",
  });
  assert.deepEqual(await posted(`account=${"x".repeat(20_000)}`), {
    account: "main",
    service: "notes",
  });
  assert.deepEqual(
    await Effect.runPromise(
      formOf({ headers: {}, query_params: { service: "notes" } })
    ),
    { service: "notes" }
  );
  // A GET's body, and one announced as too long, are not read.
  const unread = {
    query_params: { service: "notes" },
    request_body: bodyOf("service=other"),
  };
  assert.deepEqual(
    await Effect.runPromise(formOf({ ...unread, headers: {}, method: "GET" })),
    { service: "notes" }
  );
  assert.deepEqual(
    await Effect.runPromise(formOf({ ...unread, headers: {}, method: "POST" })),
    { service: "notes" }
  );
  assert.deepEqual(
    await Effect.runPromise(
      formOf({
        ...unread,
        headers: { "content-length": "999999" },
        method: "POST",
      })
    ),
    { service: "notes" }
  );
});
