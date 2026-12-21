import { createHash, createPublicKey, verify } from "node:crypto";

import { Schema } from "effect";

import { accessMessage, accessScope, verifyAccess } from "./access.ts";
import type { AccessSnapshot } from "./access.ts";
import { canonical } from "./canonical.ts";
import { openCutoff } from "./index.ts";
import type { Domain } from "./index.ts";
import { configuration } from "./telemetry-shape.ts";
import type { Restart, Telemetry } from "./telemetry-shape.ts";
import {
  compareManagedUsage,
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "./telemetry.ts";

const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const signature = Schema.String.check(Schema.isPattern(/^[a-f0-9]{128}$/u));
const publicKey = Schema.String.check(
  Schema.isPattern(/^302a300506032b6570032100[a-f0-9]{64}$/u)
);
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const policy = Schema.Struct({
  coverage: configuration,
  maxAgeMs: positive,
  accessKey: publicKey,
  telemetryKey: publicKey,
  manifestKey: publicKey,
});
const point = Schema.Struct({
  cutoffId: hash,
  fencedAtMs: positive,
  capturedAtMs: positive,
});
const signed = Schema.Struct({ message: Schema.NonEmptyString, signature });
const bundle = Schema.Struct({
  point,
  access: signed,
  telemetry: signed,
  inventory: Schema.Record(Schema.String, Schema.NullOr(hash)),
  signature,
});
const strict = { onExcessProperty: "error" } as const;
export const readPolicy = Schema.decodeUnknownSync(policy, strict);
export const readBundle = Schema.decodeUnknownSync(bundle, strict);
export type Policy = typeof policy.Type;
export type Bundle = typeof bundle.Type;
type Point = typeof point.Type;
export interface Usage {
  readonly leasePresent: boolean;
  readonly telemetry: Telemetry;
  readonly restart?: Restart;
}
export interface Managed {
  readonly snapshot: AccessSnapshot;
}
export interface Extraction {
  readonly inventory: Bundle["inventory"];
  readonly usage: Usage;
  readonly databaseTimeMs: number;
  readonly managed?: Managed;
}

export const restartTables = [
  "gateway_usage_progress",
  "gateway_usage_ranges",
  "gateway_usage_admissions",
  "ledger_usage_losses",
] as const;
export const telemetryTables = (coverage: Policy["coverage"]) => {
  const names = [
    "gateway_outbox",
    "ledger_attempts",
    "ledger_intervals",
    "ledger_rates",
  ];
  if (coverage.toolWeeks) {
    names.push("ledger_tool_weeks");
  }
  if (coverage.restartFrom !== undefined) {
    names.push("gateway_usage_writer", ...restartTables);
  }
  return names.map((name) => `public.${name}`);
};

const digest = (value: Schema.Json) =>
  createHash("sha256").update(canonical(value)).digest("hex");

const manifest = (rules: Policy, body: Omit<Bundle, "signature">) =>
  canonical({
    version: "pool-managed-restore/v1",
    policy: digest(rules),
    point: body.point,
    access: digest(body.access),
    telemetry: digest(body.telemetry),
    inventory: body.inventory,
  });

export const capture = (
  rules: Policy,
  at: Point,
  data: Extraction & { readonly managed: Managed },
  sign: (issuer: Domain | "manifest", message: string) => string
): Bundle => {
  const { pool } = rules.coverage;
  const access = accessMessage(
    { ...at, scope: accessScope(pool) },
    data.managed.snapshot
  );
  const usage = telemetryMessage(
    { ...at, scope: telemetryScope(pool) },
    rules.coverage,
    data.usage.telemetry,
    data.usage.restart
  );
  const body = {
    point: at,
    access: { message: access, signature: sign("access", access) },
    telemetry: { message: usage, signature: sign("telemetry", usage) },
    inventory: data.inventory,
  };
  return readBundle({
    ...body,
    signature: sign("manifest", manifest(rules, body)),
  });
};

// Authenticate all three signatures even when the target is a subset.
// No signed file chooses its own scope, age limit, issuer or projection.
export const compareRestore = (
  rules: Policy,
  pin: string,
  evidence: Bundle,
  data: Extraction,
  target: "capture" | "managed" | "telemetry",
  nowMs: number
): string | undefined => {
  const { accessKey, telemetryKey, manifestKey, coverage, maxAgeMs } = rules;
  const { point: at } = evidence;
  const { cutoffId, capturedAtMs } = at;
  const key = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.from(manifestKey, "hex"),
  });
  if (
    new Set([accessKey, telemetryKey, manifestKey]).size !== 3 ||
    cutoffId !== pin ||
    !verify(
      null,
      Buffer.from(manifest(rules, evidence)),
      key,
      Buffer.from(evidence.signature, "hex")
    )
  ) {
    return "untrusted_cutoff";
  }
  const common = { cutoffId, maxAgeMs, nowMs };
  const access = {
    ...common,
    domain: "access",
    publicKey: accessKey,
    scope: accessScope(coverage.pool),
  } as const;
  const usage = {
    ...common,
    domain: "telemetry",
    publicKey: telemetryKey,
    scope: telemetryScope(coverage.pool),
  } as const;
  for (const trust of [access, usage]) {
    const opened = openCutoff(trust.domain, trust, evidence[trust.domain]);
    if (
      !opened ||
      opened.cutoff.fencedAtMs !== at.fencedAtMs ||
      opened.cutoff.capturedAtMs !== capturedAtMs
    ) {
      return "untrusted_cutoff";
    }
  }
  if (
    !Number.isSafeInteger(data.databaseTimeMs) ||
    data.databaseTimeMs < capturedAtMs ||
    data.databaseTimeMs - at.fencedAtMs > maxAgeMs
  ) {
    return "database_clock";
  }
  if (target !== "telemetry") {
    if (!data.managed) {
      return "missing_inventory";
    }
    const result = verifyAccess(
      access,
      evidence.access,
      data.managed.snapshot,
      data.databaseTimeMs
    );
    if (result.status === "hold") {
      return result.reason;
    }
    if (digest(data.inventory) !== digest(evidence.inventory)) {
      return "managed_content_changed";
    }
  }
  const snapshot = { ...data.usage };
  const result =
    target === "telemetry"
      ? verifyTelemetry(usage, evidence.telemetry, coverage, snapshot)
      : compareManagedUsage(
          usage,
          evidence.telemetry,
          coverage,
          snapshot,
          target
        );
  if (result.status === "hold") {
    return result.reasons.join(", ");
  }
  if (target === "telemetry") {
    const names = telemetryTables(coverage);
    if (
      Object.keys(data.inventory).length !== names.length ||
      names.some(
        (name) =>
          data.inventory[name] === null ||
          data.inventory[name] === undefined ||
          data.inventory[name] !== evidence.inventory[name]
      )
    ) {
      return "managed_content_changed";
    }
  }
  return undefined;
};
