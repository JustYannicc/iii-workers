import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { excerptText } from "../src/excerpt.ts";

const WORD = "made-up-value";

const NAMES = [
  "password",
  "password1",
  "Password Confirm",
  "password_hash",
  "passcode",
  "db_pass",
  "pwd",
  "pin",
  "otp",
  "api key",
  "api_key",
  "api.key",
  "x-api-key",
  "encryptionKey",
  "client_secret",
  "clientSecret",
  "access_token",
  "access_token_2",
  "accessToken",
  "token_value",
  "Authorization:",
  "Set-Cookie",
  "aws_credentials",
  "recovery_codes",
  "pass\u200Bword",
  "p\u0301assword",
  "\uFF50assword",
];

test("a value under a credential's name is hidden", () => {
  for (const name of NAMES) {
    for (const value of [WORD, { inner: WORD }, [WORD], 12_345]) {
      const text = excerptText({ list: [{ [name]: value }], title: "kept" });
      assert.doesNotMatch(text, /made-up-value|12345/u, name);
      assert.match(text, /hidden: looks like a credential/u, name);
      assert.match(text, /"title": "kept"/u, name);
    }
  }
});

test("a value beside or after a credential's name is hidden too", () => {
  for (const shown of [
    { name: "x-api-key", value: WORD },
    { key: "Authorization", values: [WORD] },
    { Name: "API_KEY", Value: WORD },
    ["login", "--password", WORD],
    `DB_PASSWORD=${WORD.slice(0, 4)} run`,
    `login --password ${WORD}`,
    `mysql --batch --password ${WORD}`,
    `psql --no-password --token ${WORD}`,
    `run -e DB_PASSWORD=${WORD.slice(0, 5)} image`,
    `no-reply-password=${WORD.slice(0, 5)}`,
    `curl -d "{\\"password\\":\\"${WORD.slice(0, 5)}\\"}"`,
    `{"pin_code": "${WORD.slice(0, 5)}"}`,
    `https://example.org/?token=${WORD.slice(0, 4)}`,
  ]) {
    const text = excerptText({ shown });
    assert.doesNotMatch(text, /made-/u, text);
  }
});

test("a credential that a cut runs through is hidden", () => {
  for (const start of [
    "psql postgres://example.org:Made9Up",
    "use ghp_Made9UpMade9Up",
    "curl -H 'Authorization: Bearer Made9UpMade",
    "eyJMade9UpMade9Up",
    'body {"password": "Made9',
  ]) {
    for (const end of ["…", "… (shown in part, 453 more characters)"]) {
      assert.doesNotMatch(excerptText({ text: `${start}${end}` }), /Made9/u);
    }
  }
  for (const plain of [
    "Read http://localhost:3000/notes and the basic rules…",
    "https://example.org:8443/notes/2026…",
  ]) {
    assert.ok(excerptText({ text: plain }).includes(plain), plain);
  }
});

test("hidden names stay apart, also from one that imitates a hidden name", () => {
  const text = excerptText({
    [`ghp_${"a1".repeat(12)}`]: "first",
    "[hidden: looks like a credential] 1": "second",
    [`ghp_${"b2".repeat(12)}`]: "third",
  });
  assert.equal(text.match(/^ {2}"/gmu)?.length, 3);
  assert.match(text, /"first"/u);
  assert.match(text, /"third"/u);
  assert.doesNotMatch(text, /ghp_/u);
});

test("what only sounds like a credential stays", () => {
  const plain = {
    author: "someone",
    bypass: "no",
    command: "sort --key 2 --pages=3 notes.txt",
    compass: "north",
    connect: "psql --no-password -h db1",
    fetch: ["--no-cookies", "https://example.org/"],
    items: [{ name: "colour", value: "red" }],
    max_tokens: 5,
    nextPageToken: "page-2",
    password: null,
    skip_auth: true,
  };
  assert.deepEqual(JSON.parse(excerptText(plain)), plain);
});

test("a credential inside a text or a name is hidden, and unseen characters are written out", () => {
  const header = `Bearer ${"a1B2".repeat(8)}`;
  const text = excerptText({ command: `curl -H '${header}'`, [header]: "x" });
  assert.doesNotMatch(text, /a1B2/u);
  assert.match(excerptText({ note: "one\u202Etwo" }), /one\[U\+202E\]two/u);
});

test("a name of any length is read in time", () => {
  for (const long of [
    `${"1".repeat(100_000)}a`,
    `a${"\u0301".repeat(50_000)}${"\u0316".repeat(50_000)}`,
  ]) {
    assert.ok(excerptText({ [long]: "kept" }).includes("kept"));
    assert.ok(excerptText({ name: long, value: "kept" }).includes("kept"));
  }
});

test("a value nested very deep is cut", () => {
  let deep: Schema.Json = "bottom";
  for (let depth = 0; depth < 200; depth += 1) {
    deep = { deep };
  }
  const text = excerptText(deep);
  assert.match(text, /nested too deep/u);
  assert.doesNotMatch(text, /bottom/u);
});
