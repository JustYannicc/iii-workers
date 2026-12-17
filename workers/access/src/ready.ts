// Bind a probe to one listener and generation without sending their identity.
// This detects a stale or misdirected connection inside a trusted namespace.
// It supplies no authorization for model, operator or tools requests.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { Schema } from "effect";
import type { Generation } from "iii-effect-adapters/generation";

export const challengeHeader = "x-access-challenge";
const tokenSchema = Schema.Struct({
  pool: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
});
const challengeFormat = /^[a-f0-9]{64}\.[a-f0-9]{64}$/u;
const readySchema = Schema.Struct({
  ready: Schema.Literal(true),
  proof: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(readySchema));

const binding = (token: Generation, port: number, nonce: string) => {
  const mac = (direction: string) =>
    createHmac("sha256", token.owner)
      .update(
        JSON.stringify([
          "access-ready-v1",
          direction,
          token.pool,
          token.generation,
          port,
          nonce,
        ])
      )
      .digest("hex");
  return { challenge: `${nonce}.${mac("request")}`, proof: mac("response") };
};

export const challengeFor = (expected: Generation, port: number) => {
  if (
    !Schema.is(tokenSchema)(expected) ||
    !expected.pool.trim() ||
    !expected.owner.trim() ||
    !Number.isSafeInteger(expected.generation)
  ) {
    return;
  }
  return binding(expected, port, randomBytes(32).toString("hex"));
};

export const proofFor = (
  token: Generation,
  port: number,
  challenge: string
) => {
  if (!challengeFormat.test(challenge)) {
    return;
  }
  const expected = binding(token, port, challenge.slice(0, 64));
  return timingSafeEqual(
    Buffer.from(challenge),
    Buffer.from(expected.challenge)
  )
    ? expected.proof
    : undefined;
};

export const confirms = (body: string, expected: string) => {
  const reply = decode(body, { onExcessProperty: "error" });
  return timingSafeEqual(Buffer.from(reply.proof), Buffer.from(expected));
};
