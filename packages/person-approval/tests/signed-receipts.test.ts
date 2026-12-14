import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { NeedsPersonApproval, requirePersonApproval } from "../src/index.ts";
import type { Reason } from "../src/index.ts";
import { RECEIPT_KEY_ENV } from "../src/receipt-key.ts";
import {
  argumentsDigest,
  canonicalJson,
  engineInfo,
  GateStandIn,
} from "../src/testing.ts";
import type { Signing } from "../src/testing.ts";

const order = defineFunction({
  description: "Places an order.",
  error: NeedsPersonApproval,
  id: "shop::order::place",
  input: Schema.Struct({ item: Schema.String, quantity: Schema.Int }),
  onBehalf: "spends",
  output: Schema.Struct({ placed: Schema.Boolean }),
});

const placed: string[] = [];
const orderLive = implement(order, (input) =>
  Effect.gen(function* placeOrder() {
    yield* requirePersonApproval(order);
    placed.push(`${input.quantity} ${input.item}`);
    return { placed: true };
  })
);

const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };
const milk = { item: "milk", quantity: 2 };

const gateKey = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519");
const pem = (key: KeyObject) =>
  key.export({ format: "pem", type: "spki" }).toString();

/**
 * The receipt key's file for one test: `contents`, no file at all, or (`folder`) a folder in its
 * place, which exists and cannot be read as a file.
 */
const keyFile = (contents: string | undefined | { folder: true }) => {
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
  const file = path.join(folder, "approval-receipt.pub");
  if (Predicate.isString(contents)) {
    writeFileSync(file, contents);
  } else if (contents !== undefined) {
    mkdirSync(file);
  }
  process.env[RECEIPT_KEY_ENV] = file;
  onTestFinished(() => {
    Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
    rmSync(folder, { force: true, recursive: true });
  });
};

/** A person allowed the call; the gate answers signed as `signing` says, or unsigned. */
const allowed = (signing: Omit<Signing, "key"> & { key?: KeyObject } = {}) => {
  gate.clear();
  placed.length = 0;
  gate.signing = { key: gateKey.privateKey, ...signing };
  gate.decide("person_allows", "s_1", order.id, milk);
};

/** What a wide event says of the receipt key, when it says anything. */
const ReceiptKeyField = Schema.Struct({
  personApproval: Schema.Struct({ receiptKey: Schema.String }),
});
const receiptKeyOf = Schema.decodeUnknownOption(ReceiptKeyField);

const placeMilk = async () => {
  const receiptKeys: string[] = [];
  const result = await Effect.runPromise(
    Effect.result(call(order, milk, fromSession)).pipe(
      Effect.provide(
        serve(orderLive, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(
            testLayer({
              caller: { worker: "harness" },
              onEvent: (event) => {
                for (const said of Option.toArray(receiptKeyOf(event))) {
                  receiptKeys.push(said.personApproval.receiptKey);
                }
              },
            })
          )
        )
      )
    )
  );
  const reason: Reason | undefined =
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
      ? result.failure.reason
      : undefined;
  const [receiptKey] = receiptKeys;
  return { placedNow: [...placed], reason, receiptKey, result };
};

const json = (text: string) =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(text));

test("the arguments' digest matches the gate's, byte for byte", () => {
  const args = json(
    '{"b": [1, 2.0, "x\\u001bé"], "a": {"é": true, "z": null, "Z": -0.0}, "n": 1.5, "_caller_worker_id": "w"}'
  );
  assert.equal(
    argumentsDigest(args),
    "sha256:5a38ef6c468509d96fad55f88fb359545f8865a68b164ce440b4fe6534855212"
  );
});

test("floats are written as serde_json writes them", () => {
  const floats = json(
    '{"f": [1.5e-7, 1e21, 0.1, 1e16, -2.5e-5, 1e-5, 1e-6, 1.2345678901234567e19, 5e-324, 123456789012.25, 2.0, -0.0]}'
  );
  assert.equal(
    canonicalJson(floats),
    '{"f":[1.5e-7,1e+21,0.1,1e+16,-0.000025,0.00001,1e-6,1.2345678901234567e+19,5e-324,123456789012.25,2,0]}'
  );
  assert.equal(
    argumentsDigest(floats),
    "sha256:1f0c5a4bba6f29259fb8cb8f81986ed851d2abbc83e7fe8e8937a0465791ea5c"
  );
});

test("an answer signed by the deployment's key approves, and each consume sends a fresh nonce", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  const first = await placeMilk();
  assert.ok(first.result._tag === "Success", JSON.stringify(first.result));
  assert.deepEqual(first.placedNow, ["2 milk"]);
  assert.equal(first.receiptKey, "signed");
  gate.decide("person_allows", "s_1", order.id, milk);
  const second = await placeMilk();
  assert.ok(second.result._tag === "Success", JSON.stringify(second.result));
  const [a, b] = gate.nonces;
  assert.match(a ?? "", /^[0-9a-f]{32}$/u);
  assert.match(b ?? "", /^[0-9a-f]{32}$/u);
  assert.notEqual(a, b);
});

const forged: [string, Omit<Signing, "key"> & { key?: KeyObject }][] = [
  ["signed by another key", { key: otherKey.privateKey }],
  [
    "with its consumed time changed after signing",
    {
      answers: (answer) => ({
        ...answer,
        consumed_at: (answer.consumed_at ?? 0) + 1,
      }),
    },
  ],
  [
    "signed for another function",
    { signs: (signed) => ({ ...signed, function_id: "shop::order::cancel" }) },
  ],
  [
    "signed for another namespace",
    { signs: (signed) => ({ ...signed, namespace: "elsewhere" }) },
  ],
  [
    "signed for another session",
    { signs: (signed) => ({ ...signed, session_id: "s_2" }) },
  ],
  [
    "signed for other arguments",
    {
      signs: (signed) => ({
        ...signed,
        arguments: { item: "milk", quantity: 20 },
      }),
    },
  ],
  [
    "replayed from another consume",
    { signs: (signed) => ({ ...signed, nonce: "0".repeat(32) }) },
  ],
  [
    "without a signature",
    { answers: ({ signature: _dropped, ...answer }) => answer },
  ],
  [
    "without its consumed time",
    { answers: ({ consumed_at: _dropped, ...answer }) => answer },
  ],
];

for (const [how, signing] of forged) {
  test(`with a key file, an approval ${how} is refused as receipt_unsigned`, async () => {
    keyFile(pem(gateKey.publicKey));
    allowed(signing);
    const { placedNow, reason } = await placeMilk();
    assert.equal(reason, "receipt_unsigned");
    assert.deepEqual(placedNow, []);
  });
}

test("with a key file, an unsigned approval is refused as receipt_unsigned", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  gate.signing = undefined;
  const { placedNow, reason } = await placeMilk();
  assert.equal(reason, "receipt_unsigned");
  assert.deepEqual(placedNow, []);
});

test("with a key file, a refusal needs no signature and keeps its own reason", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  gate.clear();
  const { reason } = await placeMilk();
  assert.equal(reason, "not_allowed");
});

test("without a key file, an unsigned approval is taken, and the event says there was no key", async () => {
  keyFile(undefined);
  allowed();
  gate.signing = undefined;
  const { placedNow, receiptKey, result } = await placeMilk();
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(placedNow, ["2 milk"]);
  assert.equal(receiptKey, "none");
});

for (const [what, contents] of [
  ["text that is no key", "not a key\n"],
  ["nothing readable (a folder)", { folder: true }],
  [
    "an RSA public key",
    pem(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey),
  ],
] as const) {
  test(`a key file holding ${what} refuses even a signed approval, and spends no receipt`, async () => {
    keyFile(contents);
    allowed();
    const { placedNow, reason, receiptKey } = await placeMilk();
    assert.equal(reason, "receipt_unsigned");
    assert.equal(receiptKey, "unusable");
    assert.deepEqual(placedNow, []);
    assert.equal(gate.size, 1);
  });
}
