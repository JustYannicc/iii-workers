import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { onTestFinished, test } from "vitest";

import { writerSignals } from "../src/signals.ts";

const json = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

test("accounts that cannot renew are published with the inventory that named them", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  const accounts = [
    { position: 2, provider: "codex", reason: "provider_busy", until: 9 },
  ] as const;
  signals.renewals(accounts);
  signals.record("scheduled_inventory_available");
  await signals.close();
  const {
    observedAt,
    accounts: written,
    ...rest
  } = json(await readFile(`${file}.renewals`, "utf-8"));
  assert.deepEqual(written, accounts);
  const report = json(await readFile(file, "utf-8"));
  for (const [key, value] of Object.entries(rest)) {
    assert.deepEqual(value, report[key], key);
  }
  assert.ok(
    JSON.stringify(report.rows).includes(
      `"observedAt":${JSON.stringify(observedAt)}`
    )
  );
});

test("a failed inventory says nothing about renewals", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  signals.renewals(undefined);
  signals.record("scheduled_inventory_unavailable");
  await signals.close();
  await assert.rejects(readFile(`${file}.renewals`));
});
