// RFC 6238, appendix B: its own test vectors, as a bare seed and as the address a QR code holds.
import assert from "node:assert/strict";

import { test } from "vitest";

import { totp } from "../src/one-time-code.ts";

const SHA1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const SHA256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";

/** The address a QR code holds. */
const at = (more: string) => `otpauth://totp/Shop:sam?secret=${SHA1}${more}`;

test("a bare seed makes the six-digit code an app shows", () => {
  assert.equal(totp(SHA1, 59_000), "287082");
  assert.equal(
    totp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq", 59_000),
    "287082"
  );
});

test("an otpauth address is followed: its digits, period and hash", () => {
  assert.equal(totp(at(""), 59_000), "287082");
  assert.equal(totp(at("&digits=8"), 59_000), "94287082");
  assert.equal(totp(at("&digits=8&period=60"), 119_000), "94287082");
  assert.equal(
    totp(`otpauth://totp/x?secret=${SHA256}&algorithm=SHA256&digits=8`, 59_000),
    "46119246"
  );
});

test("what is no seed throws, without repeating it", () => {
  for (const seed of [
    "",
    "not base32!",
    "otpauth://hotp/x?secret=GEZDGNBV",
    "otpauth://totp/x",
    "otpauth://totp/x?secret=GEZDGNBV&digits=0",
    "otpauth://totp/x?secret=GEZDGNBV&algorithm=MD5",
  ]) {
    assert.throws(() => totp(seed, 0), /^Error: the one-time-code/u, seed);
  }
});
