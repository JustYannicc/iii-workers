import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto";

import { expect, it } from "vitest";

import { accessMessage, accessScope, verifyAccess } from "../src/access.ts";
import type { AccessSnapshot } from "../src/access.ts";
import { cutoffMessage, openCutoff } from "../src/index.ts";
import type { Trust } from "../src/index.ts";

const hex = () => randomBytes(32).toString("hex");
const keys = () => generateKeyPairSync("ed25519");
const issuer = keys();
const publicKey = (pair: ReturnType<typeof keys>) =>
  pair.publicKey.export({ format: "der", type: "spki" }).toString("hex");
const signed = (message: string, pair = issuer) => ({
  message,
  signature: sign(null, Buffer.from(message), pair.privateKey).toString("hex"),
});
const pool = randomUUID();
const scope = accessScope(pool);
const cutoffId = hex();
const cutoff = { scope, cutoffId, fencedAtMs: 1000, capturedAtMs: 1010 };
const trust: Trust = {
  domain: "access",
  scope,
  cutoffId,
  publicKey: publicKey(issuer),
  nowMs: 1100,
  maxAgeMs: 120,
};

it("shares one canonical format while separating domains", () => {
  const payload = { z: [null, true, "text"], a: { b: 1, c: 2 } };
  const message = cutoffMessage("telemetry", cutoff, payload);
  expect(message).toBe(
    cutoffMessage("telemetry", cutoff, { a: { c: 2, b: 1 }, z: payload.z })
  );
  const evidence = signed(message);
  expect(
    openCutoff("telemetry", { ...trust, domain: "telemetry" }, evidence)
  ).toEqual({ cutoff, payload });
  expect(openCutoff("access", trust, evidence)).toBeUndefined();
  expect(openCutoff("telemetry", trust, evidence)).toBeUndefined();
});

const original = cutoffMessage("access", cutoff, { n: 1 });
const evidence = signed(original);
it.each([
  ["wrong issuer", signed(original, keys())],
  [
    "edited bytes",
    { ...evidence, message: original.replace('"n":1', '"n":2') },
  ],
  ["edited signature", { ...evidence, signature: `${hex()}${hex()}` }],
  [
    "trailing signature data",
    { ...evidence, signature: `${evidence.signature}00` },
  ],
  ["duplicate fields", signed(original.replace('"n":1', '"n":1,"n":1'))],
  ["different encoding", signed(original.replace('"n":1', '"n":1.0'))],
  [
    "unrecognized format",
    signed(original.replace("pool-restore/v1", "pool-restore/v2")),
  ],
  ["missing field", signed(original.replace('"payload":{"n":1},', ""))],
  [
    "unrecognized field",
    signed(original.replace('{"cutoff":', '{"extra":0,"cutoff":')),
  ],
  [
    "postdated fence",
    signed(original.replace('"fencedAtMs":1000', '"fencedAtMs":1030')),
  ],
  [
    "stale signed cutoff",
    signed(cutoffMessage("access", { ...cutoff, cutoffId: hex() }, { n: 1 })),
  ],
] as const)("holds evidence with %s", (_, input) => {
  expect(openCutoff("access", trust, input)).toBeUndefined();
});
it.each([
  { scope: hex() },
  { cutoffId: hex() },
  { publicKey: publicKey(keys()) },
  { publicKey: "" },
  { maxAgeMs: 0 },
  { maxAgeMs: 99 },
  { nowMs: 1005 },
  { nowMs: Number.NaN },
  { nowMs: 2 ** 54 },
])("requires valid independent pins and time %#", (override) => {
  expect(
    openCutoff("access", { ...trust, ...override }, evidence)
  ).toBeUndefined();
});
it.each([0.1, -0, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "\uD800"])(
  "rejects ambiguous scalar %#",
  (value) => {
    expect(() => cutoffMessage("access", cutoff, { value })).toThrow(
      "Invalid restore cutoff"
    );
  }
);

const actor = randomUUID();
const target = randomUUID();
const oldKey = randomUUID();
const secret = hex();
const document = {
  revision: 2,
  users: [{ id: actor, active: true, userName: "test", externalId: "member" }],
  groups: [],
  counters: [],
  credentials: [
    {
      id: target,
      owner: actor,
      kind: "session",
      issued: 501,
      expiresAt: 5000,
      parent: null,
      digest: secret,
    },
  ],
};
const fingerprint = hex();
const state: AccessSnapshot = {
  counts: { audit: 4, enrollment: 1, outbox: 0 },
  directory: {
    issuer: "https://example.org",
    fingerprint,
    document: JSON.stringify(document),
  },
  audit: [
    {
      sequence: 1,
      atMs: 500,
      actor: "system",
      action: "policy",
      target: fingerprint,
    },
    { sequence: 3, atMs: 501, actor, action: "issue.session", target },
    { sequence: 4, atMs: 502, actor, action: "issue.tools", target: oldKey },
    { sequence: 5, atMs: 503, actor, action: "revoke", target: oldKey },
  ],
  lastSequence: 5,
  enrollment: [{ team: "example", atMs: 500, enrolled: 1 }],
  lease: {
    pool,
    owner: randomUUID(),
    generation: 2,
    expiresAtUs: 1_050_000,
  },
  outbox: [],
};
const reference = signed(accessMessage(cutoff, state));
it("accepts a directory with a group that has no external ID", () => {
  const groups = [{ id: randomUUID(), displayName: "Example", members: [] }];
  const kept: AccessSnapshot = {
    ...state,
    directory: {
      ...state.directory,
      document: JSON.stringify({ ...document, groups }),
    },
  };
  const own = signed(accessMessage(cutoff, kept));
  expect(verifyAccess(trust, own, kept, 1050)).toEqual({
    status: "evidence_matches",
  });
});
it("holds while the lease is live on either clock and discloses no protected data", () => {
  const held = { status: "hold", reason: "live_lease" };
  expect(verifyAccess(trust, reference, state, 1049)).toEqual(held);
  expect(
    verifyAccess({ ...trust, nowMs: 1049 }, reference, state, 1100)
  ).toEqual(held);
  expect(verifyAccess(trust, reference, state, 1050)).toEqual({
    status: "evidence_matches",
  });
  for (const marker of [actor, target, oldKey, secret, state.lease.owner]) {
    expect(reference.message).not.toContain(marker);
  }
});
it("ignores no part of the protected snapshot", () => {
  const changed: AccessSnapshot[] = [
    { ...state, lease: { ...state.lease, owner: randomUUID() } },
    { ...state, lease: { ...state.lease, generation: 1 } },
    { ...state, lastSequence: 6 },
    { ...state, audit: [state.audit[0]] },
    {
      ...state,
      audit: [
        ...state.audit,
        { sequence: 6, atMs: 909, action: "list", actor, target: "keys" },
      ],
      counts: { ...state.counts, audit: 5 },
      lastSequence: 6,
    },
    { ...state, enrollment: [{ ...state.enrollment[0], enrolled: 0 }] },
    {
      ...state,
      directory: {
        ...state.directory,
        document: JSON.stringify({ ...document, credentials: [] }),
      },
    },
    { ...state, directory: { ...state.directory, fingerprint: hex() } },
  ];
  for (const snapshot of changed) {
    expect(verifyAccess(trust, reference, snapshot, 1100).status).toBe("hold");
  }
});
const pending = {
  delivery: randomUUID(),
  operation: "key.revoke",
  outcome: "applied",
  occurredAtUs: 503_000,
  attempts: 1,
  retryAtUs: 6_000_000,
} as const;
it("holds an exact pending delivery and detects replay, changed retry state or disappearance", () => {
  const snapshot = {
    ...state,
    counts: { ...state.counts, outbox: 1 },
    outbox: [pending],
  };
  const proof = signed(accessMessage(cutoff, snapshot));
  expect(verifyAccess(trust, proof, snapshot, 1100)).toEqual({
    status: "hold",
    reason: "pending_delivery",
  });
  const changed = { status: "hold", reason: "state_mismatch" };
  expect(verifyAccess(trust, reference, snapshot, 1100)).toEqual(changed);
  expect(verifyAccess(trust, proof, state, 1100)).toEqual(changed);
  for (const edit of [
    { attempts: 2 },
    { retryAtUs: 7_000_000 },
    { delivery: randomUUID() },
  ]) {
    expect(
      verifyAccess(
        trust,
        proof,
        { ...snapshot, outbox: [{ ...pending, ...edit }] },
        1100
      )
    ).toEqual(changed);
  }
});
it("holds malformed input, missing sections and a revoked session still present", () => {
  const invalid = { status: "hold", reason: "invalid_snapshot" };
  expect(verifyAccess(trust, reference, state, 0)).toEqual(invalid);
  // @ts-expect-error External callers can omit evidence.
  expect(verifyAccess(trust, undefined, state, 1100)).toEqual({
    status: "hold",
    reason: "untrusted_cutoff",
  });
  expect(
    // @ts-expect-error Missing tables must never default to empty.
    verifyAccess(trust, reference, { ...state, outbox: undefined }, 1100)
  ).toEqual(invalid);
  const invalidStates: AccessSnapshot[] = [
    { ...state, directory: { ...state.directory, document: secret } },
    {
      ...state,
      directory: {
        ...state.directory,
        document: JSON.stringify({ ...document, counters: undefined }),
      },
    },
    {
      ...state,
      audit: [
        ...state.audit,
        { sequence: 6, actor, action: "logout", target, atMs: 600 },
      ],
      counts: { ...state.counts, audit: 5 },
      lastSequence: 6,
    },
    {
      ...state,
      counts: { ...state.counts, outbox: 2 },
      outbox: [pending, pending],
    },
    {
      ...state,
      counts: { ...state.counts, outbox: 1 },
      outbox: [{ ...pending, attempts: 0 }],
    },
  ];
  for (const snapshot of invalidStates) {
    expect(verifyAccess(trust, reference, snapshot, 1100)).toEqual(invalid);
    expect(() => accessMessage(cutoff, snapshot)).toThrow(
      "Invalid Access snapshot"
    );
  }
});

it("refuses to seal another pool or a partial extract under the intended cutoff", () => {
  const partial: AccessSnapshot[] = [
    { ...state, lease: { ...state.lease, pool: randomUUID() } },
    {
      ...state,
      audit: [
        state.audit[0],
        ...state.audit.slice(1, 2),
        ...state.audit.slice(3),
      ],
    },
    { ...state, counts: { ...state.counts, enrollment: 2 } },
    { ...state, counts: { ...state.counts, outbox: 1 } },
  ];
  for (const incomplete of partial) {
    expect(() => accessMessage(cutoff, incomplete)).toThrow(
      "Invalid Access snapshot"
    );
    expect(verifyAccess(trust, reference, incomplete, 1100)).toEqual({
      status: "hold",
      reason: "invalid_snapshot",
    });
  }
});

const observed = (enrolled: number): AccessSnapshot => {
  const enrollmentDigest = createHash("sha256")
    .update(`${Buffer.from("example").toString("hex")}:500:${enrolled}`)
    .digest("hex");
  return {
    ...state,
    directory: {
      ...state.directory,
      document: JSON.stringify({ ...document, enrollmentDigest }),
    },
    enrollment: [{ ...state.enrollment[0], enrolled }],
  };
};
it("checks enrollment against the directory and rejects a coherent older copy", () => {
  const latest = observed(3);
  const proof = signed(accessMessage(cutoff, latest));
  expect(verifyAccess(trust, proof, latest, 1100).status).toBe(
    "evidence_matches"
  );
  expect(verifyAccess(trust, proof, observed(2), 1100)).toEqual({
    status: "hold",
    reason: "state_mismatch",
  });
  expect(() =>
    accessMessage(cutoff, { ...latest, enrollment: state.enrollment })
  ).toThrow("Invalid Access snapshot");
});

it("binds the restart of enrollment tracking to the signed snapshot", () => {
  const team = Buffer.from("example").toString("hex");
  const enrollmentDigest = createHash("sha256")
    .update(`from:600|${team}:500:1,${team}:600:3`)
    .digest("hex");
  const restart = {
    sequence: 6,
    atMs: 600,
    action: "enrollment.rebaseline",
    actor,
    target: "usage",
  };
  const snapshot: AccessSnapshot = {
    ...state,
    directory: {
      ...state.directory,
      document: JSON.stringify({ ...document, enrollmentDigest }),
    },
    enrollment: [
      state.enrollment[0],
      { team: "example", atMs: 600, enrolled: 3 },
    ],
    audit: [...state.audit, restart],
    counts: { ...state.counts, audit: 5, enrollment: 2 },
    lastSequence: 6,
  };
  const proof = signed(accessMessage(cutoff, snapshot));
  expect(verifyAccess(trust, proof, snapshot, 1100).status).toBe(
    "evidence_matches"
  );
  for (const entry of [
    { ...restart, atMs: 599 },
    { ...restart, action: "other" },
  ]) {
    expect(() =>
      accessMessage(cutoff, { ...snapshot, audit: [...state.audit, entry] })
    ).toThrow("Invalid Access snapshot");
  }
});
