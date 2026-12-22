// The deployment's receipt key: the public half of the Ed25519 key approval-gate signs its
// receipt answers with, so a worker that answers `approval::receipt::consume` in the gate's place
// cannot approve anything. Nothing of the key is ever logged.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Effect, Schema } from "effect";
import { setFunctionFact } from "iii-effect";

import { argumentsDigest, canonicalJson } from "./canonical.ts";

/** The environment variable a deployment names the key's file in. */
export const RECEIPT_KEY_ENV = "APPROVAL_RECEIPT_KEY_FILE";
/** The file read without it, in the worker's working directory. */
export const RECEIPT_KEY_FILE = "approval-receipt.pub";

const PEM_HEADER = "-----BEGIN PUBLIC KEY-----";
const SIGNATURE_BYTES = 64;
const NONCE_BYTES = 16;
const KEY_ID_CHARS = 16;

/**
 * `none`: no `approval-receipt.pub` in the working directory and no `APPROVAL_RECEIPT_KEY_FILE`, so
 * answers are taken unsigned, as before signed receipts. `unusable`: a file that is not an Ed25519
 * public key in SPKI PEM, cannot be read, or is named by `APPROVAL_RECEIPT_KEY_FILE` and missing, so
 * nothing is approved.
 */
export type ReceiptKey =
  | { readonly _tag: "none" }
  | { readonly _tag: "unusable" }
  | { readonly _tag: "key"; readonly key: KeyObject };

const NONE: ReceiptKey = { _tag: "none" };
const UNUSABLE: ReceiptKey = { _tag: "unusable" };

const parse = (pem: string): Effect.Effect<ReceiptKey> =>
  Effect.try(() => createPublicKey({ format: "pem", key: pem })).pipe(
    Effect.map((key): ReceiptKey =>
      pem.trimStart().startsWith(PEM_HEADER) &&
      key.type === "public" &&
      key.asymmetricKeyType === "ed25519"
        ? { _tag: "key", key }
        : UNUSABLE
    ),
    Effect.orElseSucceed(() => UNUSABLE)
  );

/** Node's failure for a file that is not there. */
const Missing = Schema.Struct({ code: Schema.Literal("ENOENT") });
const isMissing = Schema.is(Missing);

// A missing file means no key only where nobody named one: a file the environment names and that
// is not there (a typo, a volume not mounted yet) refuses rather than turning the check off. Read
// synchronously: a few hundred bytes, and no wait that a handler on a test clock could miss.
const load = (file: string, named: boolean): Effect.Effect<ReceiptKey> =>
  Effect.try(() => readFileSync(file, "utf-8")).pipe(
    Effect.flatMap(parse),
    Effect.catchTag("UnknownError", (unreadable) =>
      Effect.succeed(isMissing(unreadable.cause) && !named ? NONE : UNUSABLE)
    )
  );

// Read once per process and kept, per path: a deployment names one and restarts its workers when it
// changes the key, and every function's metadata says what was read (`receipt_key`, below), so a
// worker still holding an old half, or none, shows in a listing of the engine's functions.
const loaded = new Map<string, ReceiptKey>();

/** The receipt key this process checks the gate's answers with, read when the package loads. */
export const receiptKey: Effect.Effect<ReceiptKey> = Effect.suspend(() => {
  const named = process.env[RECEIPT_KEY_ENV];
  const file = path.resolve(named ?? RECEIPT_KEY_FILE);
  const known = loaded.get(file);
  if (known !== undefined) {
    return Effect.succeed(known);
  }
  return load(file, named !== undefined).pipe(
    Effect.tap((key) =>
      Effect.sync(() => {
        loaded.set(file, key);
      })
    )
  );
});

/** A fresh value for one consume: 32 lowercase hex characters. */
export const freshNonce = Effect.sync(() =>
  randomBytes(NONCE_BYTES).toString("hex")
);

/** What the client sent and the gate answered, from which it rebuilds what the gate signed. */
export interface Signed {
  readonly nonce: string;
  readonly session_id: string;
  readonly function_id: string;
  readonly namespace: string | undefined;
  readonly arguments: Schema.Json;
  readonly consumed_at: number;
  /** Set when the consume asked for an allow of the call shown whole. */
  readonly shown_whole?: true;
}

/** The exact text the gate signs for an approved consume. */
export const signedText = (signed: Signed): string => {
  const text = {
    approved: true,
    arguments_digest: argumentsDigest(signed.arguments),
    consumed_at: signed.consumed_at,
    function_id: signed.function_id,
    namespace: signed.namespace ?? null,
    nonce: signed.nonce,
    session_id: signed.session_id,
    v: 1,
  };
  // Only when it was asked: the text of every other answer is as it always was.
  return canonicalJson(
    signed.shown_whole === true ? { ...text, shown_whole: true } : text
  );
};

/**
 * Whether `signature` (standard base64 of 64 bytes) is the key's Ed25519 signature over the text
 * rebuilt from `signed`. Anything malformed is false.
 */
export const verifies = (
  key: KeyObject,
  signed: Signed,
  signature: string
): Effect.Effect<boolean> => {
  const bytes = Buffer.from(signature, "base64");
  if (
    bytes.length !== SIGNATURE_BYTES ||
    bytes.toString("base64") !== signature
  ) {
    return Effect.succeed(false);
  }
  return Effect.try(() =>
    verify(null, Buffer.from(signedText(signed), "utf-8"), key, bytes)
  ).pipe(Effect.orElseSucceed(() => false));
};

const FACT: Record<ReceiptKey["_tag"], string> = {
  key: "signed",
  none: "none",
  unusable: "unusable",
};

/** The first 16 hex characters of the SHA-256 of a public key's SPKI DER: which key, never the key. */
export const keyId = (key: KeyObject): string =>
  createHash("sha256")
    .update(key.export({ format: "der", type: "spki" }))
    .digest("hex")
    .slice(0, KEY_ID_CHARS);

// Read at start, so every function the worker registers says on its metadata which receipt key it
// checks with: `signed` (and `receipt_key_id`, which key), `none` or `unusable`.
const atStart = Effect.runSync(receiptKey);
setFunctionFact("receipt_key", FACT[atStart._tag]);
if (atStart._tag === "key") {
  setFunctionFact("receipt_key_id", keyId(atStart.key));
}
