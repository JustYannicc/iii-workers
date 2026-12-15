// The host's functions Luma's MCP server lacks: what each asks connect to send to Luma's API, and
// what it makes of the answer.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { addGuests, cancelEvent, ServiceRefused } from "../src/contracts.ts";
import { luma, ok } from "./fixtures.ts";

test("cancelling asks Luma for a token, then cancels with it, and never returns it", async () => {
  const { run, sent } = luma((request) =>
    request.path === "/v1/events/cancel/request"
      ? ok({ cancellation_token: "tok-123", guest_count: 12, is_paid: true })
      : ok({})
  );
  const result = await run(
    call(cancelEvent, { event_id: "evt-Meetup1", refund: true })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    canceled: true,
    guest_count: 12,
    was_paid: true,
  });
  assert.deepEqual(
    sent.map((s) => [s.path, s.body]),
    [
      ["/v1/events/cancel/request", { event_id: "evt-Meetup1" }],
      [
        "/v1/events/cancel",
        {
          cancellation_token: "tok-123",
          event_id: "evt-Meetup1",
          should_refund: true,
        },
      ],
    ]
  );
  assert.doesNotMatch(JSON.stringify(result.success), /tok-123/u);
});

test("an event Luma does not know is a refusal with its status, and nothing more is sent", async () => {
  const { run, sent } = luma({
    body: { message: "Event not found" },
    status: 404,
  });
  const result = await run(call(cancelEvent, { event_id: "evt-Nope" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 404 });
  assert.ok(!result.failure.message.includes("Event not found"));
  assert.equal(sent.length, 1);
});

test("an id that is not an event id is refused before anything is sent", async () => {
  const { run, sent } = luma(ok({}));
  const result = await run(
    call(cancelEvent, { event_id: "../v1/webhooks/list" })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("adding guests names the ticket type and says who Luma skipped", async () => {
  const { run, sent } = luma(ok({ skipped: [{ email: "bob@example.com" }] }));
  const result = await run(
    call(addGuests, {
      event_id: "evt-Meetup1",
      guests: [
        { email: "ada@example.com", name: "Ada" },
        { email: "bob@example.com" },
      ],
      ticket_type_id: "ttype-Free",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.skipped, ["bob@example.com"]);
  assert.deepEqual(sent[0]?.body, {
    event_id: "evt-Meetup1",
    guests: [
      { email: "ada@example.com", name: "Ada" },
      { email: "bob@example.com" },
    ],
    ticket: { event_ticket_type_id: "ttype-Free" },
  });
});
