import { createHash } from "node:crypto";

import { Schema } from "effect";

import { canonical } from "./canonical.ts";
import { cutoffMessage, openCutoff } from "./index.ts";
import type { Cutoff, Evidence, Trust } from "./index.ts";

const id = Schema.String.check(Schema.isUUID(4));
const text = Schema.String.check(Schema.isNonEmpty(), Schema.isTrimmed());
const hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const credential = Schema.Struct({
  id,
  owner: id,
  parent: Schema.NullOr(id),
  digest: hex,
  kind: Schema.Literals(["session", "admin", "short", "static", "tools"]),
  issued: positive,
  expiresAt: positive,
});
const directory = Schema.Struct({
  enrollmentDigest: Schema.optionalKey(
    Schema.Union([hex, Schema.Literal("unverified")])
  ),
  users: Schema.Array(
    Schema.Struct({
      id,
      userName: Schema.NonEmptyString,
      externalId: Schema.NonEmptyString,
      active: Schema.Boolean,
    })
  ),
  groups: Schema.Array(
    Schema.Struct({
      id,
      externalId: Schema.optionalKey(Schema.NonEmptyString),
      displayName: Schema.NonEmptyString,
      members: Schema.Array(id),
    })
  ),
  counters: Schema.Array(
    Schema.Struct({ owner: id, minute: count, count: positive })
  ),
  credentials: Schema.Array(credential),
  revision: count,
});
const audit = Schema.Struct({
  sequence: positive,
  atMs: positive,
  actor: text,
  action: text,
  target: text,
});
const enrollment = Schema.Struct({
  team: text,
  atMs: positive,
  enrolled: count,
});
const delivery = Schema.Struct({
  delivery: id,
  occurredAtUs: positive,
  operation: Schema.Literals([
    "key.revoke",
    "model.enable",
    "model.disable",
    "account.enroll",
    "account.sign_in",
    "account.retire",
  ]),
  outcome: Schema.Literals(["applied", "failed", "uncertain"]),
  attempts: count,
  retryAtUs: Schema.NullOr(positive),
});
const state = Schema.Struct({
  counts: Schema.Struct({
    audit: positive,
    enrollment: positive,
    outbox: count,
  }),
  directory: Schema.Struct({
    issuer: text,
    fingerprint: hex,
    document: Schema.NonEmptyString,
  }),
  audit: Schema.NonEmptyArray(audit),
  lastSequence: positive,
  enrollment: Schema.NonEmptyArray(enrollment),
  lease: Schema.Struct({
    pool: text,
    owner: text,
    generation: positive,
    expiresAtUs: positive,
  }),
  outbox: Schema.Array(delivery),
});
export type AccessSnapshot = typeof state.Type;
const strict = { onExcessProperty: "error" } as const;
const decodeState = Schema.decodeUnknownSync(state);
const decodeDirectory = Schema.decodeUnknownSync(directory);
const unique = (values: readonly string[]) =>
  new Set(values).size === values.length;

/** Derive the pin from the independently configured pool name. */
export const accessScope = (pool: string) =>
  createHash("sha256")
    .update(canonical(["pool-restore/access", pool]))
    .digest("hex");

const complete = (data: AccessSnapshot, cutoff: Cutoff) =>
  accessScope(data.lease.pool) === cutoff.scope &&
  data.counts.audit === data.audit.length &&
  data.counts.enrollment === data.enrollment.length &&
  data.counts.outbox === data.outbox.length &&
  data.audit.findLast((row) => row.action === "policy")?.target ===
    data.directory.fingerprint;

const history = (
  data: AccessSnapshot,
  cutoff: Cutoff,
  keys: ReadonlyMap<string, typeof credential.Type>
) => {
  const issued = new Set<string>();
  let previous = 0;
  for (const entry of data.audit) {
    if (entry.sequence <= previous || entry.atMs > cutoff.capturedAtMs) {
      return;
    }
    previous = entry.sequence;
    if (
      (entry.action === "revoke" || entry.action === "logout") &&
      keys.has(entry.target)
    ) {
      return;
    }
    if (entry.action.startsWith("issue.")) {
      if (issued.has(entry.target)) {
        return;
      }
      issued.add(entry.target);
      const key = keys.get(entry.target);
      if (
        key &&
        (entry.actor !== key.owner ||
          entry.action !== `issue.${key.kind}` ||
          entry.atMs !== key.issued)
      ) {
        return;
      }
    }
  }
  return previous <= data.lastSequence ? issued : undefined;
};

// The Access projection orders by team in C collation, then at_ms.
// Hex keeps delimiters unambiguous even for an unexpected team name.
const enrollmentDigest = ({
  audit: entries,
  enrollment: rows,
}: AccessSnapshot) => {
  const baseline = entries.findLast(
    (row) => row.action === "enrollment.rebaseline"
  );
  return createHash("sha256")
    .update(baseline ? `from:${baseline.atMs}|` : "")
    .update(
      rows
        .map(
          ({ team, atMs, enrolled }) =>
            `${Buffer.from(team).toString("hex")}:${atMs}:${enrolled}`
        )
        .join(",")
    )
    .digest("hex");
};

const validate = (snapshot: AccessSnapshot, cutoff: Cutoff) => {
  const data = decodeState(snapshot, strict);
  if (!complete(data, cutoff)) {
    return;
  }
  const raw: unknown = JSON.parse(data.directory.document);
  const doc = decodeDirectory(raw, strict);
  const active = new Set(
    doc.users.filter((user) => user.active).map((user) => user.id)
  );
  const keys = new Map(doc.credentials.map((key) => [key.id, key]));
  const issued = history(data, cutoff, keys);
  if (
    (doc.enrollmentDigest !== undefined &&
      doc.enrollmentDigest !== "unverified" &&
      doc.enrollmentDigest !== enrollmentDigest(data)) ||
    JSON.stringify(raw) !== data.directory.document ||
    data.audit[0].action !== "policy" ||
    !issued ||
    keys.size !== doc.credentials.length ||
    !unique(doc.credentials.map((key) => key.digest)) ||
    !unique(doc.users.map((user) => user.id)) ||
    !unique(doc.groups.map((group) => group.id)) ||
    doc.credentials.some((key) => {
      if (
        !issued.has(key.id) ||
        !active.has(key.owner) ||
        key.issued >= key.expiresAt
      ) {
        return true;
      }
      const maxLifetime =
        key.kind === "session" || key.kind === "static"
          ? 90 * 86_400_000
          : 900_000;
      if (key.expiresAt - key.issued > maxLifetime) {
        return true;
      }
      if (key.kind === "admin") {
        return key.parent !== null || key.expiresAt - key.issued !== 900_000;
      }
      if (key.parent === null) {
        return key.kind !== "session";
      }
      const parent = keys.get(key.parent);
      return (
        key.kind === "session" ||
        parent?.kind !== "session" ||
        parent.owner !== key.owner ||
        parent.issued > key.issued ||
        parent.expiresAt < key.expiresAt
      );
    }) ||
    !unique(
      data.enrollment.map((row) => JSON.stringify([row.team, row.atMs]))
    ) ||
    data.enrollment.some((row) => row.atMs > cutoff.capturedAtMs) ||
    !unique(data.outbox.map((row) => row.delivery)) ||
    data.outbox.some(
      (row) =>
        row.occurredAtUs / 1000 > cutoff.capturedAtMs ||
        (row.attempts === 0) !== (row.retryAtUs === null)
    )
  ) {
    return;
  }
  return data;
};

const commitment = (data: AccessSnapshot) => ({
  state: createHash("sha256").update(canonical(data)).digest("hex"),
});

/** Source only. Sign outside the library and retain independently of the backup. */
export const accessMessage = (
  cutoff: Cutoff,
  snapshot: AccessSnapshot
): string => {
  try {
    const data = validate(snapshot, cutoff);
    if (data) {
      return cutoffMessage("access", cutoff, commitment(data));
    }
  } catch {
    // Keep protected rows and parse errors local.
  }
  throw new Error("Invalid Access snapshot");
};

export type AccessResult =
  | {
      readonly status: "hold";
      readonly reason:
        | "untrusted_cutoff"
        | "invalid_snapshot"
        | "state_mismatch"
        | "live_lease"
        | "pending_delivery";
    }
  | { readonly status: "evidence_matches" };

/** A read-only comparison. Even matching evidence grants no authority to start services. */
export const verifyAccess = (
  trust: Trust,
  evidence: Evidence,
  snapshot: AccessSnapshot,
  databaseTimeMs: number
): AccessResult => {
  try {
    const verified = openCutoff("access", trust, evidence);
    if (!verified) {
      return { status: "hold", reason: "untrusted_cutoff" };
    }
    const { cutoff, payload } = verified;
    const data = validate(snapshot, cutoff);
    if (
      !data ||
      !Number.isSafeInteger(databaseTimeMs) ||
      databaseTimeMs < cutoff.capturedAtMs
    ) {
      return { status: "hold", reason: "invalid_snapshot" };
    }
    if (canonical(payload) !== canonical(commitment(data))) {
      return { status: "hold", reason: "state_mismatch" };
    }
    if (data.lease.expiresAtUs / 1000 > Math.min(databaseTimeMs, trust.nowMs)) {
      return { status: "hold", reason: "live_lease" };
    }
    if (data.outbox.length !== 0) {
      return { status: "hold", reason: "pending_delivery" };
    }
    return { status: "evidence_matches" };
  } catch {
    return { status: "hold", reason: "invalid_snapshot" };
  }
};
