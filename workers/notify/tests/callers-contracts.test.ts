// A worker that notify stands on, over others, writes notify's contracts down by hand, since a
// dependency on it would close a circle. What it sends has to be what notify takes.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { notifyPerson, withdrawNotice } from "onepassword/callees";
import { test } from "vitest";

import { notify, withdraw } from "../src/contracts.ts";

const strict = { onExcessProperty: "error" } as const;

test("onepassword's notices are ones notify takes, every field of them", () => {
  assert.equal(notifyPerson.id, notify.id);
  // Whom it reaches is notify's to say, and the caller's copy only repeats it.
  assert.equal(notifyPerson.onBehalf, notify.onBehalf);
  const takes = Schema.decodeUnknownSync(notify.input, strict);
  for (const urgency of ["normal", "urgent"] as const) {
    // Required: a field onepassword gets new is a type error here until it is held up to notify too.
    const notice: Required<typeof notifyPerson.input.Type> = {
      body: "b",
      deliveryId: "d",
      details: "e",
      title: "t",
      urgency,
    };
    assert.deepEqual(takes(notice), notice);
  }
});

test("onepassword takes a notice back the way notify is asked to", () => {
  assert.equal(withdrawNotice.id, withdraw.id);
  assert.equal(withdrawNotice.onBehalf, withdraw.onBehalf);
  const asked: Required<typeof withdrawNotice.input.Type> = { deliveryId: "d" };
  assert.deepEqual(
    Schema.decodeUnknownSync(withdraw.input, strict)(asked),
    asked
  );
});
