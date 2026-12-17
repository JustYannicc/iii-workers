import assert from "node:assert/strict";
import { createSecretKey, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import { Option, Schema } from "effect";
import { test } from "vitest";

import { Change, adminMode, signature } from "../src/admin-record.ts";
import { makeIntake } from "../src/intake.ts";
import {
  DEFAULTS,
  logRecord,
  NOON,
  openStore,
  temporaryFile,
} from "./harness.ts";

const change = { operation: "key.revoke", outcome: "applied" } as const;
const adminKey = createSecretKey(randomBytes(32));
const event = {
  action: "administration",
  ...change,
  delivery: randomUUID(),
  at: NOON,
};
const signed = (body: string) => ({
  ...logRecord({}, NOON + 1000),
  body,
  attributes: {
    "evlog.wide_event": true,
    "admin.proof": signature(adminKey, body),
  },
});
const authentic = signed(JSON.stringify(event));
const canary = "synthetic-private-detail";

test("the producer rejects extra details and unknown operations before SQL", () => {
  const decode = Schema.decodeUnknownOption(Change, {
    onExcessProperty: "error",
  });
  for (const attempt of [
    { ...change, actor: canary },
    { ...change, target: { id: canary } },
    { ...change, traceId: canary },
    { ...change, operation: "key.logout" },
  ]) {
    assert.ok(Option.isNone(decode(attempt)));
  }
});

test("live and catch-up authenticate the same exact record and never write unrelated bytes", ({
  onTestFinished,
}) => {
  const file = temporaryFile(onTestFinished);
  const store = openStore(file);
  onTestFinished(() => {
    store.close();
  });
  const intake = makeIntake(store.writer, {
    settings: () => DEFAULTS,
    now: () => NOON,
    adminKey,
  });
  const unrelated = logRecord(
    { action: "chat", nested: { text: canary } },
    NOON
  );
  const forged = [
    unrelated,
    logRecord(event, NOON),
    {
      ...authentic,
      attributes: {
        ...authentic.attributes,
        "admin.proof": [authentic.attributes["admin.proof"]],
      },
    },
    { ...authentic, body: JSON.stringify({ ...event, outcome: "failed" }) },
    {
      ...authentic,
      attributes: {
        ...authentic.attributes,
        "admin.proof": signature(
          createSecretKey(randomBytes(32)),
          authentic.body
        ),
      },
    },
    signed(JSON.stringify({ ...event, actor: canary })),
    signed(JSON.stringify({ ...event, operation: "key.read" })),
    signed(JSON.stringify({ ...event, request: { secret: canary } })),
    signed(JSON.stringify({ ...event, outcome: "unknown" })),
    signed(`{"traceId":"${canary}",${authentic.body.slice(1)}`),
    signed(`{"operation":"${canary}",${authentic.body.slice(1)}`),
  ];
  for (const row of forged) {
    intake.accept(row);
  }
  intake.catchUp(forged);
  intake.flush();
  assert.equal(intake.counts().stored, 0);
  intake.accept({ ...authentic, service_name: canary, trace_id: canary });
  intake.flush();
  intake.catchUp([{ ...authentic, timestamp_unix_nano: (NOON + 4000) * 1e6 }]);
  const result = store.searchAll({ conditions: [], limit: 10 });
  assert.equal(result.hits.length, 1);
  assert.deepEqual(result.hits[0]?.event, event);
  assert.equal(intake.counts().duplicates, 1);
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    if (existsSync(path)) {
      const bytes = readFileSync(path);
      assert.ok(!bytes.includes(canary));
      assert.ok(!bytes.includes(authentic.attributes["admin.proof"]));
    }
  }
});

test("a missing mode or unsafe key cannot silently enable general recording", ({
  onTestFinished,
}) => {
  const file = temporaryFile(onTestFinished);
  assert.equal(adminMode({}), undefined);
  assert.throws(() => adminMode({ POOL_NAME: "example" }));
  assert.throws(() => adminMode({ EVENTS_ADMIN_KEY_FILE: file }));
  assert.throws(() => adminMode({ EVENTS_MODE: "unknown" }));
  const env = {
    EVENTS_MODE: "admin-only",
    EVENTS_ADMIN_KEY_FILE: file,
    EVENTS_DATA_DIR: "isolated",
  };
  assert.throws(() => adminMode(env));
  writeFileSync(file, "invalid", { mode: 0o600 });
  assert.throws(() => adminMode(env));
  writeFileSync(file, randomBytes(32).toString("hex"));
  chmodSync(file, 0o644);
  assert.throws(() => adminMode(env));
  chmodSync(file, 0o600);
  assert.ok(adminMode(env));
});
