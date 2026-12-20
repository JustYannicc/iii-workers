import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { Reason, Status, status } from "../src/status.ts";

test("the status read accepts only protocol one and closed reasons", () => {
  assert.equal(status.id, "pools::status");
  assert.equal(status.readOnly, true);
  const decode = Schema.decodeUnknownSync(Status);
  const ready = { protocol: 1, ready: true };
  assert.deepEqual(decode(ready), ready);
  for (const reason of [
    "starting",
    "access_unavailable",
    "ledger_unavailable",
    "draining",
    "stopped",
  ]) {
    assert.ok(Schema.is(Reason)(reason));
    const closed = { protocol: 1, ready: false, reason };
    assert.deepEqual(decode(closed), closed);
  }
  for (const extra of [
    { protocol: 2 },
    { reason: "other" },
    { ready: 1 },
    { streams: 1 },
    { holds: 1 },
    { requests: 1 },
    { people: 1 },
    { unexpected: null },
    { owner: "private" },
    { generation: 1 },
  ]) {
    const invalid = { ...ready, ...extra };
    assert.throws(() => decode(invalid));
    assert.throws(() => Schema.encodeUnknownSync(Status)(invalid));
  }
});

test("the registry advertises the same closed set of status keys", () => {
  assert.partialDeepStrictEqual(
    Schema.toJsonSchemaDocument(status.output).schema,
    {
      propertyNames: { enum: ["protocol", "ready", "reason"] },
    }
  );
});
