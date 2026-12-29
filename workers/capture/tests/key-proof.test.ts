import assert from "node:assert/strict";

import { test } from "vitest";

import { isSignedBy, makeValues, WITHIN_MS } from "../src/key-proof.ts";
import { ADDRESS, makeDevice } from "./key-device.ts";

const NOW = 1_800_000_000_000;

// Signed with Web Crypto, so that this isn't only checked against itself.
const SIGNED = {
  address: "https://iii.example.com",
  key: "BIS_XkDjmu7-BvdFmfLoZIjQOe_PmpI9MFFAmoSu3sgu9wr074ZT4JUhOPwb6NPvmJqbz5J8DDSpwvrykjfR08g",
  origin: "https://page.example.com",
  purpose: "tabs",
  random: "ACmjBHWPTp5CoOiTu-UngySv-Rz62v_fAohUIOXkOMQ",
  timeMs: 1_798_543_200_000,
};
const SIGNATURE =
  "ckIg_NzV_nea9zV49MaTVK11_33AVtCvB8LowemLeX46YIbSMt85ZxMzjelUIwNxOXvVyHdfUrXkqyrqdySixg";

test("a signature counts for exactly what was signed", () => {
  assert.ok(isSignedBy(SIGNED, SIGNATURE));
  const wrong = [
    { ...SIGNED, purpose: "chats" },
    { ...SIGNED, address: "https://iii.example.com:444" },
    { ...SIGNED, address: `${SIGNED.address}\nx` },
    { ...SIGNED, origin: "none" },
    { ...SIGNED, random: "A".repeat(43) },
    { ...SIGNED, timeMs: SIGNED.timeMs + 1 },
    { ...SIGNED, key: makeDevice().key },
    { ...SIGNED, key: "" },
    { ...SIGNED, key: `${SIGNED.key}=` },
    { ...SIGNED, key: Buffer.alloc(65, 4).toString("base64url") },
    { ...SIGNED, key: "AoS_XkDjmu7-BvdFmfLoZIjQOe_PmpI9MFFAmoSu3sgu" },
  ];
  assert.deepEqual(
    wrong.map((expected) => isSignedBy(expected, SIGNATURE)),
    wrong.map(() => false)
  );
  const badly = [
    "",
    SIGNATURE.slice(0, -4),
    `${SIGNATURE}==`,
    Buffer.alloc(64).toString("base64url"),
  ];
  assert.deepEqual(
    badly.map((signature) => isSignedBy(SIGNED, signature)),
    badly.map(() => false)
  );
});

test("a proof is for one thing, here, now and once", () => {
  const values = makeValues(ADDRESS);
  const device = makeDevice();
  const value = values.value(NOW);
  const good = device.signs("capture-connect", value, NOW);
  const wrong = {
    "a clock far off": device.signs("capture-connect", value, NOW - 300_001),
    "a value of its own": device.signs(
      "capture-connect",
      Buffer.alloc(32, 7).toString("base64url"),
      NOW
    ),
    "a value of another listener": device.signs(
      "capture-connect",
      makeValues(ADDRESS).value(NOW),
      NOW
    ),
    "another address": device.signs(
      "capture-connect",
      value,
      NOW,
      "https://other.example.com"
    ),
    "another key": { ...good, key: makeDevice().key },
    "another purpose": device.signs("capture-pair", value, NOW),
    "another time": { ...good, time_ms: NOW + 1 },
  };
  for (const [name, proof] of Object.entries(wrong)) {
    assert.equal(values.proven("capture-connect", proof, NOW), false, name);
  }
  // None of these used the value up.
  assert.equal(
    values.proven("capture-connect", good, NOW + WITHIN_MS + 1),
    false
  );
  assert.equal(values.proven("capture-connect", good, NOW - 1), false);
  assert.equal(values.proven("capture-connect", good, NOW + 1), true);
  assert.equal(values.proven("capture-connect", good, NOW + 2), false);
  // Another signature over the same value is still the same value.
  const again = device.signs("capture-connect", value, NOW + 2);
  assert.equal(values.proven("capture-connect", again, NOW + 2), false);
  assert.equal(values.proven("capture-connect", again, NOW + WITHIN_MS), false);
});
