import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { encodeSocketStatus, SocketStatus } from "../src/socket-status.ts";
import { Status } from "../src/status.ts";

const ready = { ready: true, protocol: 1 };
const attempt = { generation: 4, launchOrdinal: 1, runSequence: 12 };
const decode = Schema.decodeUnknownSync(SocketStatus);

test("the socket encoder fixes field order and bounds every reply", () => {
  const max = Number.MAX_SAFE_INTEGER;
  for (const status of [
    ready,
    ...[
      "starting",
      "access_unavailable",
      "ledger_unavailable",
      "draining",
      "stopped",
    ].map((reason) => ({ reason, ready: false, protocol: 1 })),
  ]) {
    const input = {
      status,
      generation: max,
      launchOrdinal: max,
      runSequence: max,
    };
    const text = encodeSocketStatus(input);
    assert.ok(text !== undefined);
    assert.ok(Buffer.byteLength(text) <= 512);
    assert.deepEqual(decode(JSON.parse(text)), input);
  }
  assert.equal(
    encodeSocketStatus({ status: ready, ...attempt }),
    '{"runSequence":12,"launchOrdinal":1,"generation":4,"status":{"protocol":1,"ready":true}}'
  );
  assert.equal(
    encodeSocketStatus({
      ...attempt,
      launchOrdinal: 0,
      status: { reason: "starting", ready: false, protocol: 1 },
    }),
    '{"runSequence":12,"launchOrdinal":0,"generation":4,"status":{"protocol":1,"ready":false,"reason":"starting"}}'
  );
});

const refuse = (input: {
  readonly status: unknown;
  readonly runSequence: number;
  readonly launchOrdinal: number;
  readonly generation: number;
}) => {
  assert.throws(() => decode(input));
  assert.equal(encodeSocketStatus(input), undefined);
};

test("the socket requires the reason exactly when unready, independently of iii", () => {
  for (const status of [
    { ...ready, reason: "draining" },
    { ...ready, ready: false },
  ]) {
    assert.deepEqual(Schema.decodeUnknownSync(Status)(status), status);
    refuse({ ...attempt, status });
  }
});

test("the socket rejects extra fields, missing or unsafe counters and malformed status", () => {
  const valid = { ...attempt, status: ready };
  for (const key of Object.keys(attempt)) {
    for (const value of [
      null,
      undefined,
      -1,
      0.5,
      "1",
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      refuse({ ...valid, [key]: value });
    }
  }
  refuse({ ...valid, runSequence: 0 });
  refuse({ ...valid, generation: 0 });
  const extra = { ...valid, owner: "private" };
  refuse(extra);
  for (const status of [
    null,
    { ...ready, protocol: 2 },
    { ...ready, ready: 1 },
    { ...ready, reason: undefined },
    { ...ready, usage: 1 },
    { ...ready, ready: false, reason: "private" },
    { ...ready, ready: false, reason: null },
    { ...ready, ready: false, reason: "stopped", caller: "private" },
  ]) {
    refuse({ ...attempt, status });
  }
});
