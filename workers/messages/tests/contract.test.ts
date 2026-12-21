import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Schema } from "effect";
import { test } from "vitest";

import { contractText } from "../src/contract-document.ts";
import { chatsAdmins, chatsCreate, chatsStart } from "../src/contracts.ts";

test("backend-contract.json says what the code registers (pnpm --filter messages contract writes it)", () => {
  assert.equal(
    readFileSync(new URL("../backend-contract.json", import.meta.url), "utf-8"),
    contractText()
  );
});

for (const [contract, field, description] of [
  [
    chatsStart,
    "person",
    "Who to talk to: their name, and one of id, phone, email or username.",
  ],
  [chatsCreate, "people", "Who is in the group besides the account's owner."],
  [chatsAdmins, "add", "Members to make admins."],
  [chatsAdmins, "remove", "Admins to make plain members again."],
] as const) {
  test(`${contract.id} keeps the description of ${field} in the registered schema`, () => {
    assert.partialDeepStrictEqual(
      Schema.toJsonSchemaDocument(contract.input).schema,
      {
        properties: { [field]: { description } },
      }
    );
  });
}
