import assert from "node:assert/strict";

import { test } from "vitest";

import { readTroubles } from "../src/proxy/renewal-trouble.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
];

test("accounts that cannot renew are passed on by position, never by name", () => {
  assert.deepEqual(readTroubles("v1", slots), []);
  const found = readTroubles(
    "v1;two-b=provider_busy,1700000000000;one=route_closed,5",
    slots
  );
  assert.deepEqual(found, [
    {
      position: 2,
      provider: "claude",
      reason: "provider_busy",
      until: 1_700_000_000_000,
    },
    { position: 1, provider: "codex", reason: "route_closed", until: 5 },
  ]);
  assert.ok(!JSON.stringify(found).includes("two-b"));
});

test.each([
  null,
  "",
  "v2",
  "v1;",
  "v1;three=provider_busy,1",
  "v1;one=private words,1",
  "v1;one=other_reason,1",
  "v1;one=provider_busy",
  "v1;one=provider_busy,1;one=route_closed,2",
  "v1;one=provider_busy,1;two-b=route_closed,2;one=route_closed,2",
])("a header not entirely understood says nothing: %s", (raw) => {
  assert.equal(readTroubles(raw, slots), undefined);
});
