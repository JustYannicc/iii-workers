// The item event's poll against a stand-in for connect: what it asks the service, and what it
// reports. The loop around it is `changes()`'s own, tested in iii-effect-adapters.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { PollFailed } from "iii-effect-adapters/changes";
import { Owner } from "iii-effect-adapters/owner";
import { test } from "vitest";

import { ItemChange } from "../src/contracts.ts";
import { pollItems } from "../src/events.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

// The poll as one invocation, the way the event's poll function runs it.
const pollOnce = defineFunction({
  description: "Test: one poll of the item event.",
  error: PollFailed,
  id: "sample-service::test-poll",
  input: Schema.Struct({ cursor: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    changes: Schema.Array(ItemChange),
    cursor: Schema.String,
    owner: Schema.optional(Owner),
  }),
});

const standIn = (answer: Parameters<typeof withConnect>[1]) =>
  withConnect(
    serve(implement(pollOnce, ({ cursor }) => pollItems(cursor))).pipe(
      Layer.provide(
        settings.of({ due_limit: 1000, event_attempts: 5, poll_seconds: 60 })
      )
    ),
    answer,
    { service: service.service }
  );

test("a poll asks for the changes since the cursor and reports ids and kinds", async () => {
  const { run, sent } = standIn({
    body: {
      changes: [{ at: "2026-12-10T10:00:00Z", id: "i1", kind: "created" }],
      cursor: "c2",
    },
    status: 200,
  });
  const result = await run(call(pollOnce, { cursor: "c1" }));
  assert.deepEqual(
    sent.map(({ method, path, query }) => ({ method, path, query })),
    [{ method: "GET", path: "/v1/items/changes", query: { cursor: "c1" } }]
  );
  assert.ok(result._tag === "Success");
  // Whose the cursor is, so it goes when the person removes that account.
  const { owner, ...found } = result.success;
  assert.equal(owner?.account, "work");
  assert.deepEqual(found, {
    changes: [
      {
        at: "2026-12-10T10:00:00Z",
        event_id: "i1/2026-12-10T10:00:00Z",
        item_id: "i1",
        kind: "created",
      },
    ],
    cursor: "c2",
  });
});

test("a refusal fails the poll, so the loop backs off and the cursor stays", async () => {
  const { run } = standIn({ body: "slow down", status: 429 });
  const result = await run(call(pollOnce, { cursor: "c1" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "PollFailed");
});
