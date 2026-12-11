// The page's plain types are connect's contracts: this file stops type-checking when they drift,
// and the sample the page's tests use is something the two list functions may return.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { listAccounts, listServices } from "../src/contracts.ts";
import type { accountChanged, signIn } from "../src/contracts.ts";
import { sample } from "../ui/fixtures/sample.ts";
import type {
  AccountEvent,
  AccountList,
  AccountsInput,
  ServiceList,
  ServicesInput,
  SignInInput,
  SignInLink,
} from "../ui/src/types.ts";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(proof: Same<A, B>) => proof;

await test("the page's types are the contracts' output types", () => {
  assert.equal(same<ServiceList, typeof listServices.output.Type>(true), true);
  assert.equal(same<AccountList, typeof listAccounts.output.Type>(true), true);
  assert.equal(same<SignInLink, typeof signIn.output.Type>(true), true);
  assert.equal(
    same<AccountEvent, typeof accountChanged.input.Type>(true),
    true
  );
});

await test("what the page sends is each contract's input type", () => {
  assert.equal(same<ServicesInput, typeof listServices.input.Type>(true), true);
  assert.equal(same<AccountsInput, typeof listAccounts.input.Type>(true), true);
  assert.equal(same<SignInInput, typeof signIn.input.Type>(true), true);
});

await test("the sample is something the list functions may return", () => {
  assert.doesNotThrow(() =>
    Schema.decodeUnknownSync(listServices.output)({ services: sample.services })
  );
  assert.doesNotThrow(() =>
    Schema.decodeUnknownSync(listAccounts.output)({ accounts: sample.accounts })
  );
});
