import { createPublicKey, verify } from "node:crypto";

import { Schema } from "effect";

import { canonical } from "./canonical.ts";

const domainName = Schema.Literals(["access", "telemetry"]);
const pin = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const metadata = Schema.Struct({
  scope: pin,
  cutoffId: pin,
  fencedAtMs: positive,
  capturedAtMs: positive,
});
const authority = Schema.Struct({
  domain: domainName,
  scope: pin,
  cutoffId: pin,
  publicKey: Schema.String.check(
    Schema.isPattern(/^302a300506032b6570032100[0-9a-f]{64}$/u)
  ),
  nowMs: positive,
  maxAgeMs: positive,
});
const signed = Schema.Struct({
  message: Schema.NonEmptyString,
  signature: Schema.String.check(Schema.isPattern(/^[0-9a-f]{128}$/u)),
});
const version = "pool-restore/v1";
const envelope = Schema.Struct({
  version: Schema.Literal(version),
  domain: domainName,
  cutoff: metadata,
  payload: Schema.Json,
});
const strict = { onExcessProperty: "error" } as const;
const readBody = Schema.decodeUnknownSync(envelope);
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(envelope));
const readAuthority = Schema.decodeUnknownSync(authority);
const readEvidence = Schema.decodeUnknownSync(signed);

export type Domain = typeof domainName.Type;
export type Cutoff = typeof metadata.Type;
export type Trust = typeof authority.Type;
export type Evidence = typeof signed.Type;

/** Source side. Sign the UTF-8 bytes externally, after fencing all writers. */
export const cutoffMessage = (
  domain: Domain,
  cutoff: Cutoff,
  payload: Schema.Json
): string => {
  try {
    const body = readBody({ version, domain, cutoff, payload }, strict);
    if (body.cutoff.fencedAtMs <= body.cutoff.capturedAtMs) {
      return canonical(body);
    }
  } catch {
    // Neither a parser diagnostic nor its input belongs in a report.
  }
  throw new Error("Invalid restore cutoff");
};

/** Authenticate protected evidence. The domain reader must still validate its payload. */
export const openCutoff = (
  domain: Domain,
  trust: Trust,
  evidence: Evidence
): { readonly cutoff: Cutoff; readonly payload: Schema.Json } | undefined => {
  try {
    const pinned = readAuthority(trust, strict);
    const { message, signature } = readEvidence(evidence, strict);
    const key = createPublicKey({
      key: Buffer.from(pinned.publicKey, "hex"),
      format: "der",
      type: "spki",
    });
    if (
      domain !== pinned.domain ||
      key.asymmetricKeyType !== "ed25519" ||
      !verify(null, Buffer.from(message), key, Buffer.from(signature, "hex"))
    ) {
      return;
    }
    const body = decode(message, strict);
    const { cutoff, payload } = body;
    if (
      body.domain === domain &&
      cutoff.scope === pinned.scope &&
      cutoff.cutoffId === pinned.cutoffId &&
      cutoff.capturedAtMs <= pinned.nowMs &&
      pinned.nowMs - cutoff.fencedAtMs <= pinned.maxAgeMs &&
      cutoffMessage(domain, cutoff, payload) === message
    ) {
      return { cutoff, payload };
    }
  } catch {
    // Do not expose the private evidence in a parser error.
  }
  return undefined;
};
