import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Option, Predicate, Schema } from "effect";
import {
  call,
  defineFunction,
  functionFacts,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { onTestFinished, test } from "vitest";

import { NeedsPersonApproval, requirePersonApproval } from "../src/index.ts";
import type { Reason } from "../src/index.ts";
import {
  keyId,
  RECEIPT_KEY_ENV,
  RECEIPT_KEY_FILE,
  signedText,
  verifies,
} from "../src/receipt-key.ts";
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
 * The receipt key's file for one test, named by the environment: `contents`, (`missing`) no file at
 * that name, or (`folder`) a folder in its place, which exists and cannot be read as a file.
 */
const keyFile = (contents: string | { missing: true } | { folder: true }) => {
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
  const file = path.join(folder, RECEIPT_KEY_FILE);
  if (Predicate.isString(contents)) {
    writeFileSync(file, contents);
  } else if ("folder" in contents) {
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

// The gate digests what this worker sends, `JSON.stringify` of the same value, so each expected
// form is the gate's `canonical_json` (serde_json 1.0.157 with float_roundtrip) of that text.
test("floats are written as the gate writes what this worker sends", () => {
  const floats = json(
    '{"f": [1.5e-7, 1e21, 0.1, 1e16, -2.5e-5, 1e-5, 1e-6, 1.2345678901234567e19, 5e-324, 123456789012.25, 2.0, -0.0]}'
  );
  assert.equal(
    canonicalJson(floats),
    '{"f":[1.5e-7,1e+21,0.1,10000000000000000,-0.000025,0.00001,1e-6,12345678901234567000,5e-324,123456789012.25,2,0]}'
  );
  assert.equal(
    argumentsDigest(floats),
    "sha256:7397e51e8a98c201a6da2f39222dc75ad53f8e640af6893c269d35399d951bb9"
  );
});

test("an integer past 2^53 is written as the digits it is sent as while they fit 64 bits", () => {
  const integers = json(
    '{"id": 10000000000000000, "u": 18446744073709551615, "n": -9223372036854775808, "s": 9007199254740993, "t": 9007199254740994}'
  );
  assert.equal(
    canonicalJson(integers),
    '{"id":10000000000000000,"n":-9.223372036854776e+18,"s":9007199254740992,"t":9007199254740994,"u":1.8446744073709552e+19}'
  );
  assert.equal(
    argumentsDigest(integers),
    "sha256:dd370658da5e76a866b80c2d725db566f1d5b8740349801b3592967bdfa65a83"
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

test("with a key file, a gate that cannot sign refuses as receipt_unsigned and keeps the person's receipt", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  gate.signing = undefined;
  const { placedNow, reason } = await placeMilk();
  assert.equal(reason, "receipt_unsigned");
  assert.deepEqual(placedNow, []);
  assert.equal(gate.size, 1, "the receipt was spent");
});

test("with a key file, a gate from before signed_only that answers unsigned is still refused", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  gate.signing = undefined;
  gate.readsSignedOnly = false;
  const { placedNow, reason } = await placeMilk();
  assert.equal(reason, "receipt_unsigned");
  assert.deepEqual(placedNow, []);
});

test("with a key file a signing gate approves, and without one an unsigned gate still does", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  const signedOnly = await placeMilk();
  assert.ok(
    signedOnly.result._tag === "Success",
    JSON.stringify(signedOnly.result)
  );
  Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
  allowed();
  gate.signing = undefined;
  const without = await placeMilk();
  assert.ok(
    without.result._tag === "Success",
    "no key: an unsigned gate still approves"
  );
});

test("with a key file, a refusal needs no signature and keeps its own reason", async () => {
  keyFile(pem(gateKey.publicKey));
  allowed();
  gate.clear();
  gate.signing = { key: gateKey.privateKey };
  const { reason } = await placeMilk();
  assert.equal(reason, "not_allowed");
});

test("without a key file, an unsigned approval is taken, and the event says there was no key", async () => {
  // No file named, and none in the working directory, the package's folder.
  Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
  allowed();
  gate.signing = undefined;
  const { placedNow, receiptKey, result } = await placeMilk();
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(placedNow, ["2 milk"]);
  assert.equal(receiptKey, "none");
});

test("the key is read once: a key written later, where the worker looks, is not read until the worker restarts", async () => {
  Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-cwd-"));
  const home = process.cwd();
  process.chdir(folder);
  onTestFinished(() => {
    process.chdir(home);
    rmSync(folder, { force: true, recursive: true });
  });
  allowed();
  gate.signing = undefined;
  const before = await placeMilk();
  assert.equal(before.receiptKey, "none");
  writeFileSync(path.join(folder, RECEIPT_KEY_FILE), pem(gateKey.publicKey));
  allowed();
  gate.signing = undefined;
  const after = await placeMilk();
  assert.ok(after.result._tag === "Success", JSON.stringify(after.result));
  assert.equal(after.receiptKey, "none");
});

test("every function the worker registers says which receipt key it read at start", () => {
  // At load the tests name no file and the package's folder holds none.
  assert.equal(functionFacts().receipt_key, "none");
  assert.equal(functionFacts().receipt_key_id, undefined);
});

test("a key's id is the start of the SHA-256 of its SPKI DER, as openssl gives it", () => {
  const pinned = createPublicKey(
    [
      "-----BEGIN PUBLIC KEY-----",
      "MCowBQYDK2VwAyEAA6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=",
      "-----END PUBLIC KEY-----",
    ].join("\n")
  );
  // openssl pkey -pubin -in approval-receipt.pub -outform DER | sha256sum | cut -c1-16
  assert.equal(keyId(pinned), "a050837d85070582");
});

for (const [what, contents] of [
  ["text that is no key", "not a key\n"],
  ["nothing readable (a folder)", { folder: true }],
  ["nothing: the file it names is not there", { missing: true }],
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

// The gate's own pinned receipt (approval-gate's README, "Signed receipts"): a key made from the
// bytes 0x00 to 0x1f, its public half only here. What this package rebuilds and checks must be,
// byte for byte, what the gate signed.
test("a receipt the gate signed verifies here, rebuilt from this package's own values", () => {
  const publicKey = createPublicKey(
    [
      "-----BEGIN PUBLIC KEY-----",
      "MCowBQYDK2VwAyEAA6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=",
      "-----END PUBLIC KEY-----",
    ].join("\n")
  );
  const digest = argumentsDigest({ amount: 10, to: "a" });
  assert.equal(
    digest,
    "sha256:7c56e729164a8d612635682801cc7c48cbc87bb7684483b483d4d329c68de502"
  );
  const signed = {
    arguments: { amount: 10, to: "a" },
    consumed_at: 1_765_400_000_000,
    function_id: "pay::send",
    namespace: undefined,
    nonce: "n0nce_fixture-0123456789",
    session_id: "s_1",
  };
  const text = signedText(signed);
  assert.equal(
    text,
    '{"approved":true,"arguments_digest":"sha256:7c56e729164a8d612635682801cc7c48cbc87bb7684483b483d4d329c68de502","consumed_at":1765400000000,"function_id":"pay::send","namespace":null,"nonce":"n0nce_fixture-0123456789","session_id":"s_1","v":1}'
  );
  const signature =
    "4rW8DG0FZT/jpxJf21DoG91KAzPRliHcVe6AKie8sO4VL8D6e2iJsHNiD/pVmU8hYUUdWbeYqaZZiuc4Vrc2CA==";
  assert.equal(
    verify(
      null,
      Buffer.from(text),
      publicKey,
      Buffer.from(signature, "base64")
    ),
    true
  );
  assert.equal(Effect.runSync(verifies(publicKey, signed, signature)), true);
  assert.equal(
    Effect.runSync(
      verifies(publicKey, { ...signed, session_id: "s_2" }, signature)
    ),
    false
  );
});

/** More than the card shows. */
const long = { item: "x".repeat(5000), quantity: 2 };

const placeLong = async (input = long) => {
  const result = await Effect.runPromise(
    Effect.result(call(order, input, fromSession)).pipe(
      Effect.provide(
        serve(orderLive, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
  return result._tag === "Failure" &&
    Schema.is(NeedsPersonApproval)(result.failure)
    ? result.failure.reason
    : result._tag;
};

/** The person allowed `long` where the whole of it was shown. */
const allowedWhole = (signing: Omit<Signing, "key"> = {}) => {
  gate.clear();
  placed.length = 0;
  gate.readsShownWhole = true;
  gate.signing = { key: gateKey.privateKey, ...signing };
  gate.allowShownWhole(order, long, "s_1");
};

test("a call longer than the card runs once, when the person was shown it whole", async () => {
  keyFile(pem(gateKey.publicKey));
  allowedWhole();
  assert.equal(await placeLong(), "Success");
  assert.equal(await placeLong(), "allow_used");
  assert.equal(placed.length, 1);
  // One changed character at the end, past everything the card would show.
  allowedWhole();
  const changed = { ...long, item: `${"x".repeat(4999)}y` };
  assert.equal(await placeLong(changed), "arguments_changed");
  assert.deepEqual(placed, []);
});

test("a gate that does not know whether the call was shown whole approves no long call", async () => {
  keyFile(pem(gateKey.publicKey));
  allowedWhole();
  gate.readsShownWhole = false;
  assert.equal(await placeLong(), "not_shown_in_full");
  assert.deepEqual(placed, []);
});

test("without the gate's key nobody's word that a long call was shown whole is taken, and the receipt stays", async () => {
  Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
  allowedWhole();
  assert.equal(await placeLong(), "not_shown_in_full");
  assert.deepEqual(placed, []);
  assert.deepEqual(gate.asked, []);
  assert.equal(gate.size, 1);
});

test("that the call was shown whole is inside what the gate signs", async () => {
  keyFile(pem(gateKey.publicKey));
  allowedWhole();
  assert.equal(await placeLong(), "Success");
  // Said in the answer, and not in what was signed.
  allowedWhole({ signs: ({ shown_whole: _left, ...signed }) => signed });
  assert.equal(await placeLong(), "receipt_unsigned");
  assert.deepEqual(placed, []);
});

test("a call the card shows whole is signed over the same text as before", () => {
  const signed = {
    arguments: { amount: 10, to: "a" },
    consumed_at: 1_765_400_000_000,
    function_id: "pay::send",
    namespace: undefined,
    nonce: "n0nce_fixture-0123456789",
    session_id: "s_1",
  };
  assert.ok(!signedText(signed).includes("shown_whole"));
  assert.ok(
    signedText({ ...signed, shown_whole: true }).includes(
      '"session_id":"s_1","shown_whole":true,"v":1'
    )
  );
});
