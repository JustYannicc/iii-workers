// oxlint-disable promise/prefer-await-to-callbacks -- a connection's `lookup` option takes Node's callback-style dns.lookup
// Where a relay may go: over HTTPS, to a name, at an address that was judged and is then connected to.
import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";

import { Option, Redacted } from "effect";
import { test } from "vitest";

import { isRepositoryPath } from "../src/git-relay.ts";
import { loginOf } from "../src/git-relay/login.ts";
import { judging, reachHost } from "../src/git-relay/reach.ts";

/** What the connection is told for a name that leads to these. */
const told = (addresses: readonly string[], all: boolean) => {
  let answer: { readonly error: boolean; readonly found: unknown } | undefined;
  let lookups = 0;
  const found = addresses.map((address): LookupAddress => ({
    address,
    family: address.includes(":") ? 6 : 4,
  }));
  judging((_host, back) => {
    lookups += 1;
    back(null, found);
  })("gitlab.example.com", { all }, (error, at) => {
    answer = { error: error !== null, found: at };
  });
  assert.equal(lookups, 1, "looked up once");
  assert.ok(answer !== undefined);
  return answer;
};

test("a public address, or one of a company's own network, is the one connected to", () => {
  for (const address of [
    "151.101.1.1",
    // check-public: allow-next-line a private range's address, of nobody
    "10.1.2.3",
    // check-public: allow-next-line a private range's address, of nobody
    "192.168.7.8",
    "2606:4700::1",
    // check-public: allow-next-line a private range's address, of nobody
    "fd12:3456::1",
  ]) {
    assert.deepEqual(told([address], false), { error: false, found: address });
    const { error, found } = told([address], true);
    assert.ok(!error);
    assert.deepEqual(found, [
      { address, family: address.includes(":") ? 6 : 4 },
    ]);
  }
});

test("this machine, link-local and the like are never connected to, beside a good one either", () => {
  for (const address of [
    "127.0.0.1",
    "127.8.8.8",
    "0.0.0.0",
    // check-public: allow-next-line an address the test proves is refused
    "169.254.169.254",
    "::1",
    "::",
    "fe80::1",
    "::ffff:127.0.0.1",
    "64:ff9b::7f00:1",
  ]) {
    for (const all of [true, false]) {
      assert.ok(told([address], all).error, address);
      assert.ok(told(["151.101.1.1", address], all).error, address);
    }
  }
  assert.ok(told([], true).error, "a name that leads nowhere");
});

test("a relay goes nowhere without TLS, and to no bare number", () => {
  for (const address of [
    "http://gitlab.example.com/a/b.git",
    // check-public: allow-next-line an address the test proves is refused
    "https://151.101.1.1/a/b.git",
    // check-public: allow-next-line an address the test proves is refused
    "https://[2606:4700::1]/a/b.git",
  ]) {
    assert.throws(() => reachHost(new URL(address), { method: "GET" }));
  }
});

test("a repository is a path of plain names", () => {
  for (const good of ["team/engine", "a/b/c.d", "x_y/z-1", "_a/.config"]) {
    assert.ok(isRepositoryPath(good), good);
  }
  for (const bad of [
    "",
    "engine",
    "/team/engine",
    "team/engine/",
    "team//engine",
    "team/../other",
    "team/..",
    "team/.",
    "team/...",
    "team/-/raw",
    "team/engine.git",
    "team/engine.GIT",
    "team/en gine",
    "team/engine?x",
    "team/engine#x",
    "team/%2e%2e",
    "team\\engine/x",
    "team/engine\n",
    // check-public: allow-next-line a path the test proves is refused
    "team@elsewhere.example.com/x",
    "tëam/engine",
    `${"a/".repeat(32)}b`,
  ]) {
    assert.ok(!isRepositoryPath(bad), JSON.stringify(bad));
  }
});

test("what cannot be a token makes no login, and a login prints without one", () => {
  for (const none of [
    "",
    "short",
    "glpat-with a space",
    "glpat-with\na-line",
  ]) {
    assert.ok(Option.isNone(loginOf("oauth2", Redacted.make(none))), none);
  }
  const login = Option.getOrThrow(
    loginOf("oauth2", Redacted.make("glpat-made-up"))
  );
  assert.ok(!JSON.stringify(login).includes("glpat"));
});
