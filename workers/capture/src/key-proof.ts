// How a device proves itself: it signs seven lines with a key that never leaves it, over a value
// that came from here a moment ago. The lines are written here, from what is expected, so nothing
// a device says it signed is ever read.
import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from "node:crypto";

import { Schema } from "effect";

/** How long a value to sign is good. */
export const WITHIN_MS = 30_000;
/** How far a device's clock may be off. The value itself says how old it is. */
const CLOCK_MS = 5 * 60_000;
/** Where a browser would name its origin. A device has none. */
const NO_ORIGIN = "none";

/** What a signature is for. One for the first never passes for the second. */
export type Purpose = "capture-pair" | "capture-connect";

/** What a device sends with its signature. */
export const ProofSchema = Schema.Struct({
  key: Schema.String,
  random: Schema.String,
  signature: Schema.String,
  time_ms: Schema.Int,
});
export type Proof = typeof ProofSchema.Type;

export interface Expected {
  readonly address: string;
  readonly key: string;
  readonly origin: string;
  readonly purpose: string;
  readonly random: string;
  readonly timeMs: number;
}

/** The bytes of unpadded base64url, or nothing when it is written any other way. */
const bytesOf = (text: string) => {
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
};

// What stands before the 65 bytes of an uncompressed P-256 point in a public key's DER.
const P256 = Buffer.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200",
  "hex"
);
const POINT_BYTES = 65;
const UNCOMPRESSED = 4;
const SIGNATURE_BYTES = 64;

/** The key these 65 bytes are. Node refuses a point that isn't on the curve. */
const keyOf = (point: Uint8Array) => {
  try {
    return createPublicKey({
      format: "der",
      key: Buffer.concat([P256, point]),
      type: "spki",
    });
  } catch {
    return null;
  }
};

const publicKey = (key: string) => {
  const point = bytesOf(key);
  return point?.length === POINT_BYTES && point[0] === UNCOMPRESSED
    ? keyOf(point)
    : null;
};

const textOf = (expected: Expected) => {
  const words = [
    expected.purpose,
    expected.address,
    expected.origin,
    expected.key,
    expected.random,
  ];
  return words.some((word) => word === "" || /[\n\r]/u.test(word))
    ? undefined
    : ["iii device sign-in 1", ...words, String(expected.timeMs)].join("\n");
};

/** Whether `signature` (r and s, 64 bytes in base64url) is that key's, over exactly this. */
export const isSignedBy = (expected: Expected, signature: string) => {
  const text = textOf(expected);
  const key = publicKey(expected.key);
  const signed = bytesOf(signature);
  return (
    text !== undefined &&
    key !== null &&
    signed?.length === SIGNATURE_BYTES &&
    verify(
      "sha256",
      Buffer.from(text),
      { dsaEncoding: "ieee-p1363", key },
      signed
    )
  );
};

const SAID_BYTES = 16;
const VALUE_BYTES = 32;

/**
 * Values to sign for the listener at `address`. Nothing is kept of a value until it was used, so
 * asking for many fills nothing up: it says itself when it was made, and that it is ours.
 */
export const makeValues = (address: string) => {
  const secret = randomBytes(32);
  /** Used values, until they would be too old anyway. */
  const used = new Map<string, number>();

  const mac = (said: Uint8Array) =>
    createHmac("sha256", secret)
      .update("a value to sign\n")
      .update(said)
      .digest()
      .subarray(0, VALUE_BYTES - SAID_BYTES);

  const isOurs = (value: string, now: number) => {
    const bytes = bytesOf(value);
    if (bytes?.length !== VALUE_BYTES) {
      return false;
    }
    const said = bytes.subarray(0, SAID_BYTES);
    if (!timingSafeEqual(mac(said), bytes.subarray(SAID_BYTES))) {
      return false;
    }
    const age = now - Number(said.readBigInt64BE(0));
    return age >= 0 && age <= WITHIN_MS;
  };

  return {
    /** A new value to sign. */
    value: (now: number) => {
      const said = Buffer.alloc(SAID_BYTES);
      said.writeBigInt64BE(BigInt(now));
      randomBytes(8).copy(said, 8);
      return Buffer.concat([said, mac(said)]).toString("base64url");
    },
    /** Whether this is signed for exactly this purpose, now, and for the first time. */
    proven: (purpose: Purpose, proof: Proof, now: number) => {
      for (const [value, until] of used) {
        if (until < now) {
          used.delete(value);
        }
      }
      const good =
        isOurs(proof.random, now) &&
        Math.abs(proof.time_ms - now) <= CLOCK_MS &&
        !used.has(proof.random) &&
        isSignedBy(
          {
            address,
            key: proof.key,
            origin: NO_ORIGIN,
            purpose,
            random: proof.random,
            timeMs: proof.time_ms,
          },
          proof.signature
        );
      if (good) {
        // By the value, never by the signature: anybody can turn one into a second valid one.
        used.set(proof.random, now + WITHIN_MS);
      }
      return good;
    },
  };
};
