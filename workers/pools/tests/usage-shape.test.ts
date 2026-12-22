import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { writerSignals } from "../src/signals.ts";
import { usageHistory } from "../src/usage-shape.ts";

test("a warning recurs only after a complete check clears that provider", () => {
  const history = usageHistory();
  const both = {
    checked: ["claude", "codex"],
    codes: ["claude_unknown_field", "codex_invalid_usage"],
  } as const;
  history.observe(both);
  history.observe(both);
  history.observe(undefined);
  assert.equal(history.snapshot(), undefined);
  history.observe({ checked: [], codes: ["invalid_header"] });
  history.observe({ checked: [], codes: ["invalid_header"] });
  history.observe({ checked: ["claude"], codes: [] });
  history.observe(both);
  assert.deepEqual(history.snapshot(), {
    ...both,
    counts: {
      claude_unknown_field: 2,
      codex_invalid_usage: 1,
      invalid_header: 1,
    },
  });
  history.observe({ checked: [], codes: ["invalid_header"] });
  assert.equal(history.snapshot()?.counts.invalid_header, 2);
});

test("usage history publishes without a team verdict and matches the inventory observation", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "shape-"));
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  try {
    signals.generation(3);
    signals.declare(Date.now() + 25_000);
    const check = {
      checked: ["claude"],
      codes: ["claude_invalid_usage"],
    } as const;
    signals.record("scheduled_inventory_available", check);
    signals.record("scheduled_inventory_skipped");
    signals.record("scheduled_inventory_available", check);
    await signals.close();
    const primary = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          startedAt: Schema.Int,
          sequence: Schema.Int,
          checkedAt: Schema.Int,
          rows: Schema.Array(
            Schema.Struct({ code: Schema.String, observedAt: Schema.Int })
          ),
        })
      )
    )(await readFile(file, "utf-8"));
    const row = primary.rows.find(
      (item) => item.code === "scheduled_inventory_available"
    );
    assert.ok(row);
    const companion = `${file}.usage-shape`;
    const info = await stat(companion);
    assert.equal(info.mode % 0o1000, 0o600);
    assert.deepEqual(JSON.parse(await readFile(companion, "utf-8")), {
      ...check,
      counts: { claude_invalid_usage: 1 },
      version: 1,
      runSequence: 5,
      launchOrdinal: 2,
      generation: 3,
      startedAt: primary.startedAt,
      sequence: primary.sequence,
      checkedAt: primary.checkedAt,
      observedAt: row.observedAt,
    });
  } finally {
    await signals.close();
    await rm(dir, { recursive: true, force: true });
  }
});
