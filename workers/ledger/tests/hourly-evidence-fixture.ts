import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import type { Cutoff, Evidence } from "pool-restore";
import { telemetryMessage, telemetryScope } from "pool-restore/telemetry";
import type { Coverage, Telemetry } from "pool-restore/telemetry";

import { quarter } from "../src/contracts.ts";
import type { Commitments } from "../src/hourly-evidence.ts";
import { day } from "../src/ingest.ts";

// Synthetic signed telemetry evidence for the internal hourly read.
// Local midnight on 16 January in Berlin; the read covers the two days before.
export const zone = "Europe/Berlin";
export const end = Date.UTC(2026, 0, 15, 23);
export const start = end - 2 * day;
export const now = end + 9 * 4 * quarter;

export interface Stored {
  readonly bucket: number;
  readonly body: string;
}

// The text a stored row is read and hashed as. In PostgreSQL this is
// to_jsonb(row)::text; here any fixed text serves, since evidence and read
// hash the same bytes.
export const stored = (
  bucket: number,
  cells: readonly { readonly team: string }[],
  certified: number
): Stored => ({
  bucket,
  body: JSON.stringify({
    bucket,
    cells,
    certificate: { bucket: certified, poolSafe: false, teams: [] },
  }),
});
export const idle = Array.from({ length: 192 }, (_, i) =>
  stored(start + i * quarter, [], start + i * quarter)
);

const digest = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

export const telemetryOf = (rows: readonly Stored[]): Telemetry => ({
  counts: { attempts: 0, outbox: 0, seals: rows.length, rates: 0 },
  deliveries: [],
  seals: rows.map(({ bucket, body }) => ({ bucket, digest: digest(body) })),
  rates: [],
});

export const issuer = generateKeyPairSync("ed25519");
export const stranger = generateKeyPairSync("ed25519");
export const hex = (key: KeyObject) =>
  key.export({ type: "spki", format: "der" }).toString("hex");

export const pool = "example";
export const coverage: Coverage = {
  pool,
  firstBucket: start,
  intervalDays: 181,
};
export const cutoff: Cutoff = {
  scope: telemetryScope(pool),
  cutoffId: "b".repeat(64),
  fencedAtMs: end,
  capturedAtMs: end + 10,
};
export const trust: Commitments["trust"] = {
  domain: "telemetry",
  scope: cutoff.scope,
  cutoffId: cutoff.cutoffId,
  maxAgeMs: 12 * 3_600_000,
  publicKey: hex(issuer.publicKey),
};

export const signed = (message: string, key: KeyObject): Evidence => ({
  message,
  signature: sign(null, Buffer.from(message), key).toString("hex"),
});
export const attest = (
  telemetry: Telemetry,
  at: Cutoff,
  cover: Coverage
): Evidence =>
  signed(telemetryMessage(at, cover, telemetry), issuer.privateKey);

/** Fresh, in-scope commitments to the given rows. */
export const commitments = (rows: readonly Stored[]): Commitments => ({
  trust,
  evidence: attest(telemetryOf(rows), cutoff, coverage),
  coverage,
});
