import assert from "node:assert/strict";

import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { renewalTroubles } from "../src/proxy/renewal-trouble.ts";

// The writer of the release before has no such file.
const found = Object.values(
  import.meta.glob("../src/proxy/accounts-out.ts", { eager: true })
)[0] as { accountsOut: (routes: unknown) => unknown[] | undefined } | undefined;

test("the longest lists of the real proxy reach this writer's client", async () => {
  assert.equal(found !== undefined, process.env.PROOF_WRITER === "new");
  const slots = Array.from({ length: 100 }, (_, index) => ({
    account: `a${String(index).padStart(47, "0")}`,
    provider: "claude",
  }));
  const client = proxyClient(process.env.PROOF_SOCKET ?? "", "a".repeat(64), slots);
  const first = await client.inventory();
  assert.deepEqual(first, []);
  if (found) {
    assert.equal(found.accountsOut(first)?.length, 100);
  }
  const second = await client.inventory();
  assert.deepEqual(second, []);
  assert.equal(renewalTroubles(second)?.length, 100);
  if (found) {
    assert.equal(found.accountsOut(second), undefined);
  }
  console.log("both inventories arrived", process.env.PROOF_WRITER);
});
