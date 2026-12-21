import { readFileSync, statSync } from "node:fs";

import { Option, Schema } from "effect";

/** What Ledger itself trusts about captures, from its own configuration and
 * never from the database or the caller: the issuer's Ed25519 public key (hex
 * DER SPKI), the pool, the signed coverage and how old a capture may be. */
export interface IntakeTrust {
  readonly pool: string;
  readonly publicKey: string;
  readonly firstBucket: number;
  readonly intervalDays: number;
  readonly maxAgeMs: number;
}

const day = 86_400_000;

// The same bounds pool-restore and the hourly read hold these values to.
const TrustSchema = Schema.Struct({
  pool: Schema.String.check(Schema.isNonEmpty(), Schema.isTrimmed()),
  publicKey: Schema.String.check(
    Schema.isPattern(/^302a300506032b6570032100[0-9a-f]{64}$/u)
  ),
  firstBucket: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isMultipleOf(900_000)
  ),
  intervalDays: Schema.Int.check(
    Schema.isBetween({ minimum: 30, maximum: 366 })
  ),
  maxAgeMs: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 7 * day })
  ),
});

/** Ledger's trust from the operator's configured values, or undefined when
 * any is missing or out of bounds. */
export const readTrust = (raw: Partial<IntakeTrust>): IntakeTrust | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(TrustSchema)(raw));

// A whole number written in digits only: a blank or other value is not 0.
const digits = /^[0-9]+$/u;
const whole = (value: string | undefined) =>
  value !== undefined && digits.test(value) ? Number(value) : Number.NaN;

/** The intake's trust for `pool` from the process environment, which only the
 * operator sets, or undefined when anything is missing, malformed or the key
 * file is not owner-only, as the database URL file must be: the key is the
 * whole boundary. */
export const trustFromEnvironment = (
  pool: string,
  environment: Readonly<Record<string, string | undefined>>
): IntakeTrust | undefined => {
  try {
    const keyFile = environment.LEDGER_ISSUER_KEY_FILE;
    if (keyFile === undefined) {
      return;
    }
    const file = statSync(keyFile);
    if (!file.isFile() || file.mode % 64 !== 0) {
      return;
    }
    return readTrust({
      pool,
      publicKey: readFileSync(keyFile, "utf-8").trim(),
      firstBucket: whole(environment.LEDGER_COVERAGE_FIRST_BUCKET),
      intervalDays: whole(environment.LEDGER_INTERVAL_DAYS ?? "181"),
      maxAgeMs: whole(environment.LEDGER_EVIDENCE_MAX_AGE_MS),
    });
  } catch {
    return undefined;
  }
};
