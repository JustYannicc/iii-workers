// What a note may say of an account that signs in with another one, and what it never gives away.
import assert from "node:assert/strict";

import { test } from "vitest";

import { loginOf } from "../src/login-item.ts";
import type { LoginField } from "../src/login-item.ts";

const hint = (...fields: LoginField[]) =>
  loginOf({ fields, id: "i", tags: [], title: "t", websites: [] }).signInWith;
const note = (value: string) => hint({ kind: "note", value });

test("a line that names a provider is a hint, with the account when it names one", () => {
  const sam = { account: "sam@example.com", provider: "Google" };
  for (const line of [
    "Google, sam@example.com",
    "google , sam@example.com",
    "Sign in with Google: sam@example.com",
    "Signed in with Google (sam@example.com)",
    "Login with Google, sam@example.com",
    "Bought in 2024\r\nGoogle, sam@example.com",
  ]) {
    assert.deepEqual(note(line), sam, line);
  }
  assert.deepEqual(note("Google, this account"), {
    account: "this account",
    provider: "Google",
  });
  assert.deepEqual(note("Apple"), { account: undefined, provider: "Apple" });
  assert.deepEqual(note("Bought in 2024\rGoogle, sam@example.com"), sam);
  assert.deepEqual(hint({ kind: "signInWith", value: "GitHub, @sam" }), {
    account: "@sam",
    provider: "GitHub",
  });
});

test("what follows a provider and is no account is left out", () => {
  for (const line of [
    "Google, recovery codes: 8841 2207 9913",
    "Apple, password is hunter2",
    "X, 48213377",
    "Signed in with Google: 1234 5678",
    "Log in with GitHub - backup a1b2c-d3e4f",
    "Google, sam@example.com 1234",
  ]) {
    assert.equal(note(line)?.account, undefined, line);
  }
});

test("a long line is not searched, so a long note takes no time", () => {
  const spaces = " ".repeat(200_000);
  const started = performance.now();
  for (const line of [
    `Google,${spaces}a\u2028b`,
    `Sign in with Google,${spaces})x`,
    `Google${spaces}x`,
  ]) {
    assert.equal(note(line), undefined);
  }
  assert.ok(performance.now() - started < 500);
});

test("any other line stays where it is", () => {
  for (const line of [
    "",
    "Google password is hunter2",
    "Google: 1234 5678",
    "recovery 1234, 5678",
    "Bank, 1234",
    "x1y2z3",
  ]) {
    assert.equal(note(line), undefined, line);
  }
  // With a password there is no need to look at the note.
  assert.equal(
    hint(
      { kind: "password", value: "p" },
      { kind: "note", value: "Google, sam" }
    ),
    undefined
  );
});
