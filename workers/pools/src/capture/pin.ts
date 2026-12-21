import { createPublicKey, verify } from "node:crypto";

import { Effect, Schema } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { openCutoff } from "pool-restore";
import type { Evidence } from "pool-restore";
import { telemetryScope } from "pool-restore/telemetry";

export class HourlyUnavailable extends Schema.TaggedError<HourlyUnavailable>()(
  "HourlyUnavailable",
  {}
) {}
export const unavailable = () => new HourlyUnavailable();
export const hour = 4 * quarter;
export const hourOf = (at: number) => Math.floor(at / hour) * hour;
export const hexId = /^[a-f0-9]{64}$/u;

export interface Authorization {
  readonly token: Generation;
  readonly epoch: string;
  readonly predecessor: string;
  readonly slot: number;
}

export interface Pending extends Authorization {
  readonly cutoffId: string;
}

export interface SignedPin {
  readonly capturedAtMs: number;
  readonly cutoffId: string;
  readonly signature: string;
}

export const pinMessage = (pool: string, pin: Omit<SignedPin, "signature">) =>
  JSON.stringify({
    capturedAtMs: pin.capturedAtMs,
    cutoffId: pin.cutoffId,
    pool,
    version: "pool-pin/v1",
  });

// A writer is a capability of a single active issuer. A store must compare
// the authorization and expected revision atomically on each transition.
export interface PinWriter {
  readonly reserve: (
    pending: Pending
  ) => Effect.Effect<void, HourlyUnavailable>;
  readonly publish: (
    expected: Pending,
    pin: SignedPin,
    authorized?: () => boolean
  ) => Effect.Effect<void, HourlyUnavailable>;
}

export interface PinReader {
  readonly read: () => Effect.Effect<
    {
      readonly revision: string;
      readonly pin: SignedPin;
    },
    HourlyUnavailable
  >;
}

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      cutoffId: Schema.String.check(Schema.isPattern(hexId)),
      capturedAtMs: Schema.Int.check(Schema.isGreaterThan(0)),
      signature: Schema.String.check(Schema.isPattern(/^[a-f0-9]{128}$/u)),
    })
  ),
  { onExcessProperty: "error" }
);

// No database fallback. The operator copies the entire signed value. The
// canonical bytes are the revision of this immutable, single-use value.
export const operatorReader = (
  configured: () => string | undefined
): PinReader => ({
  read: () =>
    Effect.try({
      try: () => {
        const pin = decode(configured());
        return { revision: JSON.stringify(pin), pin };
      },
      catch: unavailable,
    }),
});

interface PinTrust {
  readonly pool: string;
  readonly publicKey: string;
  readonly maxAgeMs: number;
}

const valid = (trust: PinTrust, pin: SignedPin, now: number) => {
  const key = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.from(trust.publicKey, "hex"),
  });
  return (
    key.asymmetricKeyType === "ed25519" &&
    pin.capturedAtMs <= now &&
    hourOf(now) === hourOf(pin.capturedAtMs) &&
    verify(
      null,
      Buffer.from(pinMessage(trust.pool, pin)),
      key,
      Buffer.from(pin.signature, "hex")
    )
  );
};

// The host must verify coverage and interval digests on the same evidence.
// The second check also withholds a read crossing the next UTC boundary.
export const withLatest = <A, E, R>(
  reader: PinReader,
  trust: PinTrust,
  load: (id: string) => Effect.Effect<Evidence, E, R>,
  read: (evidence: Evidence) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* readPinned() {
    const { revision, pin } = yield* reader.read();
    if (!revision || !valid(trust, pin, Date.now())) {
      return yield* unavailable();
    }
    const evidence = Object.freeze({ ...(yield* load(pin.cutoffId)) });
    const body = openCutoff(
      "telemetry",
      {
        domain: "telemetry",
        scope: telemetryScope(trust.pool),
        publicKey: trust.publicKey,
        maxAgeMs: trust.maxAgeMs,
        cutoffId: pin.cutoffId,
        nowMs: Date.now(),
      },
      evidence
    );
    if (!body || body.cutoff.capturedAtMs !== pin.capturedAtMs) {
      return yield* unavailable();
    }
    const { fencedAtMs, capturedAtMs } = body.cutoff;
    const fresh = () => {
      const now = Date.now();
      return (
        capturedAtMs <= now &&
        hourOf(fencedAtMs) === hourOf(now) &&
        now - fencedAtMs <= trust.maxAgeMs
      );
    };
    if (!fresh()) {
      return yield* unavailable();
    }
    const result = yield* read(evidence);
    const after = yield* reader.read();
    if (
      after.revision !== revision ||
      after.pin.signature !== pin.signature ||
      !fresh()
    ) {
      return yield* unavailable();
    }
    return result;
  }).pipe(Effect.catchCause(() => Effect.fail(unavailable())));
