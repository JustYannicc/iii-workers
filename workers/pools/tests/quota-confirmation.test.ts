import assert from "node:assert/strict";

import { test } from "vitest";

import { isQuotaInput } from "../src/quota.ts";

const input = {
  token: { pool: "example", owner: "writer", generation: 1 },
  pool: "example",
  slots: [],
  maxAgeMs: 60_000,
  maxWaitMs: 1000,
  maxQueue: 10,
  pinMs: 1000,
  file: "/inventory",
  databaseFile: "/database",
  key: "key",
  credentials: "credentials",
  proxySocket: "/proxy.sock",
};

test("the quota thread accepts only an absent or one-word shared deadline", () => {
  assert.ok(isQuotaInput(input));

  const confirmation = new BigInt64Array(new SharedArrayBuffer(8));
  assert.ok(isQuotaInput({ ...input, confirmation }));
  assert.ok(
    !isQuotaInput({
      ...input,
      confirmation: new BigInt64Array(2),
    })
  );
  assert.ok(
    !isQuotaInput({
      ...input,
      confirmation: new BigInt64Array(new SharedArrayBuffer(16)),
    })
  );
});
