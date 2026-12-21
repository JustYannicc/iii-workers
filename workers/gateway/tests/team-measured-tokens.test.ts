import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Turn } from "ledger/contracts";
import type { Priced } from "ledger/testing";
import { compact } from "ledger/testing";
import { test } from "vitest";

import { Contributions } from "../src/team/contributions.ts";

const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
const attempt = (changes: Partial<Turn>): Priced => ({
  turn: {
    team: "blue",
    model: "small",
    provider: "example",
    bucket: 0,
    input: 7,
    output: 2,
    cacheRead: 2,
    cacheWrite: 1,
    final: true,
    status: "ok",
    latencyMs: null,
    waitMs: null,
    generationMs: null,
    peakStreams: null,
    actualUsd: null,
    ...changes,
  },
  cost: null,
  estimate: null,
  stale: false,
});

test("every credited settlement adds measured tokens in its own cell", () => {
  const sealer = new Contributions(0);
  const rows = [
    attempt({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }),
    attempt({ input: 0, output: 1, cacheRead: 0, cacheWrite: 0 }),
    attempt({ status: "failed" }),
    attempt({ input: null }),
    attempt({ output: null }),
    attempt({ input: null, output: null }),
  ];
  const settled: Priced[] = [];
  let previous = 0;
  for (const [i, row] of rows.entries()) {
    const caller = i < 3 ? `member-${i}` : "unknown-only";
    const delivery = { deliveryId: randomUUID(), turn: row.turn };
    assert.equal(sealer.admit(delivery, caller, directory), true);
    const credited = sealer.complete(delivery, caller);
    assert.equal(credited, i < 3);
    settled.push(row);
    const [stored] = compact(settled);
    assert.ok(stored);
    assert.equal(stored.team, row.turn.team);
    assert.equal(stored.provider, row.turn.provider);
    assert.equal(stored.model, row.turn.model);
    if (credited) {
      assert.ok(stored.measuredTokens >= previous + 1);
    } else {
      assert.equal(stored.measuredTokens, previous);
    }
    previous = stored.measuredTokens;
  }
  assert.equal(previous, 11);
  const certificate = sealer.certificate(0);
  assert.equal(certificate.poolSafe, true);
  assert.deepEqual(certificate.teams, ["blue"]);
  assert.deepEqual(certificate.cells, [
    { team: "blue", provider: "example", model: "small" },
  ]);
  const cells = compact(settled);
  assert.equal(cells[0]?.summary.input, null);
  assert.equal(cells[0]?.summary.output, null);
});
