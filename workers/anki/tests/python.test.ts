// What the worker's Python program runs on is pinned: every package by version and hash, Anki at
// the version the worker is built for. pnpm --filter anki python installs it with hashes required.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ANKI_VERSION } from "../src/machine.ts";
import { listenOf } from "../src/server.ts";

const lock = readFileSync(
  new URL("../python/requirements.txt", import.meta.url),
  "utf-8"
);
const packages = lock
  .split(/\n(?=[a-z])/u)
  .filter((entry) => /^[a-z]/u.test(entry));

await test("the lock pins Anki at the version the worker is built for", () => {
  assert.ok(
    packages.some((entry) => entry.startsWith(`anki==${ANKI_VERSION} `))
  );
});

await test("every package in the lock has an exact version and a hash", () => {
  assert.ok(packages.length > 1);
  for (const entry of packages) {
    assert.match(entry, /^[a-z0-9._-]+==[^\s;]+/u, entry.split("\n")[0]);
    assert.match(entry, /--hash=sha256:[0-9a-f]{64}/u, entry.split("\n")[0]);
  }
});

await test("ANKI_SERVE_LISTEN reads as a host and a port", () => {
  assert.deepEqual(listenOf("127.0.0.1:27701"), {
    host: "127.0.0.1",
    port: 27_701,
  });
  assert.deepEqual(listenOf("[::1]:27701"), { host: "::1", port: 27_701 });
  assert.deepEqual(listenOf("localhost:8080"), {
    host: "localhost",
    port: 8080,
  });
  for (const wrong of [
    "",
    "localhost",
    "127.0.0.1",
    "::1",
    "fe80::1",
    "[::1:27701",
    "127.0.0.1:0",
    "127.0.0.1:99999",
  ]) {
    assert.equal(listenOf(wrong), undefined, wrong);
  }
});
