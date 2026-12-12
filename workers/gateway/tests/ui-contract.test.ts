// The page's plain types are the gateway's contracts: this file stops type-checking when they drift,
// and the sample the page's tests use is something gateway::accounts::list may return.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { SIGN_IN_PROVIDERS as CONTRACT_PROVIDERS } from "../src/accounts-contract.ts";
import { accountsList } from "../src/contracts.ts";
import type {
  removeAccount,
  setEnabled,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
  balanceExplain,
} from "../src/contracts.ts";
import { sampleList } from "../ui/fixtures/sample.ts";
import { SIGN_IN_PROVIDERS } from "../ui/src/types.ts";
import type {
  AccountList,
  BalanceExplain,
  ListInput,
  RemoveInput,
  SetEnabledInput,
  SignInFinishInput,
  SignInProgress,
  SignInStarted,
  SignInStartInput,
  SignInStateInput,
} from "../ui/src/types.ts";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(proof: Same<A, B>) => proof;

await test("the page's types are the contracts' output types", () => {
  assert.equal(same<AccountList, typeof accountsList.output.Type>(true), true);
  assert.equal(
    same<SignInProgress, typeof signInFinish.output.Type>(true),
    true
  );
  assert.equal(
    same<SignInProgress, typeof signInStatus.output.Type>(true),
    true
  );
  assert.equal(same<SignInStarted, typeof signInStart.output.Type>(true), true);
  assert.equal(
    same<BalanceExplain, typeof balanceExplain.output.Type>(true),
    true
  );
});

await test("what the page sends is each contract's input type", () => {
  assert.equal(same<ListInput, typeof accountsList.input.Type>(true), true);
  assert.equal(same<SetEnabledInput, typeof setEnabled.input.Type>(true), true);
  assert.equal(same<RemoveInput, typeof removeAccount.input.Type>(true), true);
  assert.equal(
    same<SignInStartInput, typeof signInStart.input.Type>(true),
    true
  );
  assert.equal(
    same<SignInFinishInput, typeof signInFinish.input.Type>(true),
    true
  );
  assert.equal(
    same<SignInStateInput, typeof signInStatus.input.Type>(true),
    true
  );
  assert.equal(
    same<SignInStateInput, typeof signInCancel.input.Type>(true),
    true
  );
});

await test("the sample account list is one the contract accepts", () => {
  assert.doesNotThrow(() =>
    Schema.decodeUnknownSync(accountsList.output)(sampleList)
  );
});

await test("the page offers a sign-in for exactly the vendors the gateway signs in to", () => {
  assert.deepEqual(
    [...SIGN_IN_PROVIDERS].toSorted(),
    Object.keys(CONTRACT_PROVIDERS).toSorted()
  );
});
