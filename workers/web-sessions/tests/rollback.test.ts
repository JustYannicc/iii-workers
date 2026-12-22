import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, SecretRef } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { listAccounts } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { FIX } from "../src/session.ts";
import { harness } from "./harness.ts";

// Frozen fixture from 50101059f, including its Login and Why schemas.
const PreviousAccount = Schema.Struct({
  account: Schema.String,
  checked_at: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(
    Schema.Struct({
      one_time_code: Schema.optionalKey(SecretRef),
      password: SecretRef,
      username: SecretRef,
    })
  ),
  site: Schema.String,
  state: Schema.Literals(["connected", "needs_person", "signing_in"]),
  why: Schema.optionalKey(
    Schema.Literals([
      "never_signed_in",
      "signed_out",
      "second_factor",
      "captcha",
      "confirm_identity",
      "consent",
      "unexpected_redirect",
      "sign_in_failed",
      "payment_confirmation",
    ])
  ),
});

const who = { account: "personal", site: "stand-in" };
const slot = { key: "stand-in/personal", scope: "web-sessions.accounts" };
const decode = Schema.decodeUnknownSync(PreviousAccount);

test("the previous account decoder drops extra fields from the expected value", () => {
  const original = { ...who, state: "needs_person", why: "sign_in_failed" };
  assert.deepEqual(
    decode({ ...original, check_status: 429, detail: "check_refused" }),
    original
  );
});

for (const [why, sentence] of [
  ["account_not_found", "Connect could not find this account."],
  ["sign_in_incomplete", "Sign-in did not finish."],
  ["sign_in_unavailable", "Sign-in is unavailable."],
  ["not_confirmed", "The sign-in could not be confirmed."],
  [
    "check_refused",
    "The account could not be verified. The site returned HTTP 429.",
  ],
] as const) {
  test(`the previous worker can read and replace a stored ${why} after rollback`, async () => {
    const failure = {
      ...who,
      state: "needs_person" as const,
      why,
      fix: FIX[why],
    };
    const record =
      why === "check_refused" ? { ...failure, check_status: 429 } : failure;
    const result = await harness().run(
      Effect.gen(function* rollback() {
        yield* saveAccount(record);
        const listed = yield* call(listAccounts, {});
        const expected = decode(yield* call(stateGet, slot));
        const { login: _login, ...shown } = expected;
        const { swapped } = yield* call(stateSwap, {
          ...slot,
          expected,
          value: { ...who, state: "signing_in" },
        });
        return { listed, shown, swapped };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.listed.accounts, [record]);
    assert.deepEqual(result.success.shown, {
      ...who,
      state: "needs_person",
      why: "sign_in_failed",
      fix: `${sentence} ${FIX[why]}`,
    });
    assert.equal(result.success.swapped, true);
  });
}

test("the previous worker can replace a pending sign-in and the current list hides its reference", async () => {
  const result = await harness().run(
    Effect.gen(function* pending() {
      yield* saveAccount({ ...who, state: "signing_in", attempt: "pending" });
      const listed = yield* call(listAccounts, {});
      const expected = decode(yield* call(stateGet, slot));
      const { swapped } = yield* call(stateSwap, {
        ...slot,
        expected,
        value: { ...who, state: "connected" },
      });
      return { listed, expected, swapped };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.listed.accounts, [
    { ...who, state: "signing_in" },
  ]);
  assert.equal(
    result.success.expected.fix,
    "Sign-in in progress. Reference pending"
  );
  assert.equal(result.success.swapped, true);
});
