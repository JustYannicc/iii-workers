// What the README and service-contract.ts say each entry point re-exports, held true: every name
// of `connect/service-contract` through `connect/service`, and the five connect's own functions
// use through `connect/contracts`, each the same value, not a copy.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as contracts from "connect/contracts";
import * as kit from "connect/service";
import * as serviceContract from "connect/service-contract";

await test("connect/service re-exports every name of connect/service-contract", () => {
  for (const [name, value] of Object.entries(serviceContract)) {
    assert.equal(Reflect.get(kit, name), value, name);
  }
});

await test("connect/contracts re-exports the names connect's own functions use", () => {
  for (const name of [
    "AccountLabel",
    "AccountNotFound",
    "AnswerTooLarge",
    "ServiceUnavailable",
    "SignInRequired",
  ]) {
    assert.equal(
      Reflect.get(contracts, name),
      Reflect.get(serviceContract, name),
      name
    );
  }
});
