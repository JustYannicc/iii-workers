// The three conditions a build must meet, with a signing key of the tests' own.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  archiveSha256,
  CLOAKHQ_SIGNING_KEY,
  isVersion,
  platformTag,
  signedBy,
} from "../src/manifest.ts";
import { SIGNING_KEY, signed, sums } from "./support.ts";

const SUM = "a".repeat(64);
const VERSION = "159.0.8154.58.1";

test("a manifest signed by the key, of the version asked, naming one archive gives its hash", () => {
  const manifest = sums(VERSION, SUM);
  assert.deepEqual(
    archiveSha256(
      manifest,
      signed(manifest),
      VERSION,
      "linux-x64",
      SIGNING_KEY
    ),
    { sha256: SUM }
  );
  // A starred file name (binary mode in sha256sum) counts.
  const starred = Buffer.from(
    `version=${VERSION}\n${SUM} *cloakbrowser-linux-x64.tar.gz\n`
  );
  assert.deepEqual(
    archiveSha256(starred, signed(starred), VERSION, "linux-x64", SIGNING_KEY),
    { sha256: SUM }
  );
});

test("another key's signature, or a changed byte, is refused", () => {
  const manifest = sums(VERSION, SUM);
  assert.deepEqual(
    archiveSha256(
      manifest,
      signed(manifest, true),
      VERSION,
      "linux-x64",
      SIGNING_KEY
    ),
    { problem: "signature_invalid" }
  );
  const signature = signed(manifest);
  const changed = Buffer.from(
    Buffer.from(manifest).toString("utf-8").replace("darwin", "darwiN")
  );
  assert.deepEqual(
    archiveSha256(changed, signature, VERSION, "linux-x64", SIGNING_KEY),
    { problem: "signature_invalid" }
  );
  assert.equal(
    signedBy(manifest, "not base64 of 64 bytes", SIGNING_KEY),
    false
  );
  assert.equal(signedBy(manifest, signature, "c2hvcnQ="), false);
});

test("an older signed manifest cannot stand in for the version asked", () => {
  const older = sums("158.0.1.1", SUM);
  assert.deepEqual(
    archiveSha256(older, signed(older), VERSION, "linux-x64", SIGNING_KEY),
    { problem: "version_mismatch" }
  );
  // The version line must be the first line, not one further down.
  const buried = Buffer.from(
    `# comment\nversion=${VERSION}\n${SUM}  cloakbrowser-linux-x64.tar.gz\n`
  );
  assert.deepEqual(
    archiveSha256(buried, signed(buried), VERSION, "linux-x64", SIGNING_KEY),
    { problem: "version_mismatch" }
  );
});

test("a manifest without the platform's archive, or naming it twice, is refused", () => {
  const manifest = sums(VERSION, SUM);
  assert.deepEqual(
    archiveSha256(
      manifest,
      signed(manifest),
      VERSION,
      "linux-arm64",
      SIGNING_KEY
    ),
    { problem: "archive_missing" }
  );
  const twice = sums(
    VERSION,
    SUM,
    `${"c".repeat(64)}  cloakbrowser-linux-x64.tar.gz\n`
  );
  assert.deepEqual(
    archiveSha256(twice, signed(twice), VERSION, "linux-x64", SIGNING_KEY),
    { problem: "archive_missing" }
  );
});

test("CloakHQ's pinned key is a raw Ed25519 key, and only Linux builds are offered", () => {
  assert.equal(Buffer.from(CLOAKHQ_SIGNING_KEY, "base64").length, 32);
  assert.equal(platformTag("linux", "x86_64"), "linux-x64");
  assert.equal(platformTag("linux", "aarch64"), "linux-arm64");
  assert.equal(platformTag("macos", "aarch64"), undefined);
  assert.equal(platformTag("windows", "x86_64"), undefined);
  assert.equal(isVersion("159.0.8154.58.1"), true);
  assert.equal(isVersion("159.0.8154.58"), true);
  assert.equal(isVersion("159.0"), false);
  assert.equal(isVersion("../159.0.8154.58"), false);
});
