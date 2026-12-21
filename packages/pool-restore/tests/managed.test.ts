import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";

import { expect, it } from "vitest";

import type { AccessSnapshot } from "../src/access.ts";
import {
  capture,
  compareRestore,
  readBundle,
  readPolicy,
} from "../src/managed.ts";
import type { Extraction } from "../src/managed.ts";

const pair = () => generateKeyPairSync("ed25519");
const keys = { access: pair(), telemetry: pair(), manifest: pair() };
const publicKey = (issuer: keyof typeof keys) =>
  keys[issuer].publicKey
    .export({ format: "der", type: "spki" })
    .toString("hex");
const pool = "test";
const rules = readPolicy({
  accessKey: publicKey("access"),
  telemetryKey: publicKey("telemetry"),
  manifestKey: publicKey("manifest"),
  maxAgeMs: 2000,
  coverage: { pool, firstBucket: 0, intervalDays: 181 },
});
const cutoffId = randomBytes(32).toString("hex");
const at = { cutoffId, fencedAtMs: 900_000, capturedAtMs: 900_001 };
const fingerprint = "c".repeat(64);
const usage = {
  leasePresent: true,
  telemetry: {
    counts: { outbox: 0, attempts: 0, seals: 1, rates: 0 },
    deliveries: [],
    rates: [],
    seals: [{ bucket: 0, digest: fingerprint }],
  },
};
const telemetryInventory = {
  "public.gateway_outbox": fingerprint,
  "public.ledger_attempts": fingerprint,
  "public.ledger_intervals": fingerprint,
  "public.ledger_rates": fingerprint,
};
const source = {
  databaseTimeMs: 900_002,
  usage,
  inventory: {
    ...telemetryInventory,
    "public.pool_admin_audit": null,
    "public.pool_leases": fingerprint,
  },
  managed: {
    snapshot: {
      counts: { audit: 1, enrollment: 1, outbox: 0 },
      directory: {
        issuer: "example",
        fingerprint,
        document: JSON.stringify({
          users: [],
          groups: [],
          credentials: [],
          counters: [],
          revision: 1,
        }),
      },
      audit: [
        {
          sequence: 1,
          atMs: 1,
          actor: "system",
          action: "policy",
          target: fingerprint,
        },
      ],
      lastSequence: 1,
      enrollment: [{ team: "team", atMs: 1, enrolled: 1 }],
      lease: { owner: "writer", pool, generation: 1, expiresAtUs: 1000 },
      outbox: [],
    },
  },
} satisfies Extraction;
const bundle = capture(rules, at, source, (issuer, message) =>
  sign(null, Buffer.from(message), keys[issuer].privateKey).toString("hex")
);
const check = (evidence = bundle, policy = rules, nowMs = 900_002) =>
  compareRestore(policy, cutoffId, evidence, source, "managed", nowMs);

it("binds both domains, optional tables, independent policy and time to one cutoff", () => {
  expect(check(readBundle(structuredClone(bundle)))).toBeUndefined();
  for (const changed of [
    { ...bundle, inventory: { "public.pool_leases": fingerprint } },
    { ...bundle, point: { ...at, capturedAtMs: at.capturedAtMs + 1 } },
    { ...bundle, access: bundle.telemetry },
    {
      ...bundle,
      telemetry: { ...bundle.telemetry, signature: bundle.access.signature },
    },
    { ...bundle, signature: bundle.access.signature },
  ]) {
    expect(check(changed)).toBe("untrusted_cutoff");
  }
  expect(check(bundle, { ...rules, maxAgeMs: 3000 })).toBe("untrusted_cutoff");
  expect(check(bundle, rules, 902_001)).toBe("untrusted_cutoff");
  expect(check(bundle, rules, 900_000)).toBe("untrusted_cutoff");
  expect(() => readBundle({ ...bundle, other: true })).toThrow();
});

const subset = {
  inventory: telemetryInventory,
  databaseTimeMs: 900_002,
  usage: { ...usage, leasePresent: false },
};

it("requires the lease only for the full comparison", () => {
  expect(
    compareRestore(rules, cutoffId, bundle, subset, "telemetry", 900_002)
  ).toBeUndefined();
  expect(
    compareRestore(rules, cutoffId, bundle, subset, "managed", 900_002)
  ).toBe("missing_inventory");
  expect(
    compareRestore(rules, cutoffId, bundle, source, "telemetry", 900_002)
  ).toBe("lease_present");
  expect(
    compareRestore(
      rules,
      cutoffId,
      bundle,
      { ...source, usage: subset.usage },
      "managed",
      900_002
    )
  ).toBe("invalid_snapshot");
});

const compareSubset = (inventory: Extraction["inventory"]) =>
  compareRestore(
    rules,
    cutoffId,
    bundle,
    { ...subset, inventory },
    "telemetry",
    900_002
  );

it("requires every signed telemetry table even when the projection matches", () => {
  expect(compareSubset({})).toBe("managed_content_changed");
  expect(compareSubset(source.inventory)).toBe("managed_content_changed");
  expect(
    compareSubset({
      ...telemetryInventory,
      "public.ledger_rates": "b".repeat(64),
    })
  ).toBe("managed_content_changed");
});

it("accepts a signed-in administrator only as a short-lived root without children", () => {
  const owner = randomUUID();
  const admin = {
    id: randomUUID(),
    owner,
    parent: null,
    kind: "admin",
    digest: fingerprint,
    issued: 10,
    expiresAt: 900_010,
  };
  const session = {
    ...admin,
    id: randomUUID(),
    kind: "session",
    digest: "d".repeat(64),
  };
  const child = { ...session, kind: "short", parent: admin.id };
  const issue = (credentials: readonly (typeof admin | typeof child)[]) => {
    const state = source.managed.snapshot;
    const audit: AccessSnapshot["audit"] = [
      state.audit[0],
      ...credentials.map((key, index) => ({
        action: `issue.${key.kind}`,
        atMs: key.issued,
        sequence: index + 2,
        actor: owner,
        target: key.id,
      })),
    ];
    const document = JSON.stringify({
      users: [
        { id: owner, active: true, userName: "test", externalId: "test" },
      ],
      groups: [],
      counters: [],
      credentials,
      revision: 1,
    });
    const snapshot = {
      ...state,
      audit,
      lastSequence: audit.length,
      counts: { ...state.counts, audit: audit.length },
      directory: { ...state.directory, document },
    };
    const data = { ...source, managed: { ...source.managed, snapshot } };
    const evidence = capture(rules, at, data, (issuer, message) =>
      sign(null, Buffer.from(message), keys[issuer].privateKey).toString("hex")
    );
    return compareRestore(rules, cutoffId, evidence, data, "managed", 900_002);
  };
  expect(issue([admin])).toBeUndefined();
  expect(() => issue([{ ...admin, expiresAt: 900_011 }])).toThrow(
    "Invalid Access snapshot"
  );
  expect(() => issue([session, { ...admin, parent: session.id }])).toThrow(
    "Invalid Access snapshot"
  );
  expect(() => issue([admin, child])).toThrow("Invalid Access snapshot");
});
