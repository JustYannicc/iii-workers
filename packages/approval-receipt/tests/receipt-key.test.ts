// Whether an answer is the gate's: only its key's signature over exactly this text counts.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";

import { signedText, signs, verifies } from "approval-receipt";
import { canonicalJson } from "approval-receipt/canonical";
import { Effect } from "effect";
import { test } from "vitest";

const gate = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const TEXT = canonicalJson({ kind: "answer", value: "yes" });
const signed = (text: string, by = gate) =>
  sign(null, Buffer.from(text), by.privateKey).toString("base64");

test.for([
  ["the gate's own", TEXT, signed(TEXT), true],
  ["one over another text", TEXT, signed(`${TEXT} `), false],
  ["somebody else's", TEXT, signed(TEXT, stranger), false],
  ["one cut short", TEXT, signed(TEXT).slice(0, 40), false],
  ["one with something behind it", TEXT, `${signed(TEXT)}AA`, false],
  ["none at all", TEXT, "", false],
] as const)("a signature: %s", async ([, text, signature, holds]) => {
  assert.equal(
    await Effect.runPromise(signs(gate.publicKey, text, signature)),
    holds
  );
});

test("a receipt holds for its own call alone", async () => {
  const receipt = {
    arguments: { amount: 1, to: "a" },
    consumed_at: 1,
    function_id: "notes::send",
    namespace: undefined,
    nonce: "n",
    session_id: "s",
  };
  const signature = signed(signedText(receipt));
  const holds = async (changed: Partial<typeof receipt>) =>
    await Effect.runPromise(
      verifies(gate.publicKey, { ...receipt, ...changed }, signature)
    );
  assert.equal(await holds({}), true);
  assert.equal(await holds({ arguments: { amount: 2, to: "a" } }), false);
  assert.equal(await holds({ nonce: "m" }), false);
});

test("the same values are the same text, in whatever order they came", () => {
  assert.equal(
    canonicalJson({ b: [1, 2.5, null], a: { d: "ä", c: true } }),
    '{"a":{"c":true,"d":"ä"},"b":[1,2.5,null]}'
  );
});
