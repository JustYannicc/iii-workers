import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { contractText } from "../src/contract-document.ts";

await test("backend-contract.json says what the code registers (pnpm --filter messages contract writes it)", () => {
  assert.equal(
    readFileSync(new URL("../backend-contract.json", import.meta.url), "utf-8"),
    contractText()
  );
});
