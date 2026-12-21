import assert from "node:assert/strict";

import { verifyTelemetry } from "pool-restore/telemetry";
import { test } from "vitest";

import { quarter } from "../src/contracts.ts";
import { committed, matchedHours } from "../src/hourly-evidence.ts";
import {
  attest,
  coverage,
  cutoff,
  end,
  idle,
  now,
  start,
  telemetryOf,
  trust,
} from "./hourly-evidence-fixture.ts";

const complete = telemetryOf(idle);
const pins = { ...trust, nowMs: now };
const restored = (telemetry: typeof complete) => ({
  leasePresent: false,
  telemetry,
});

test("a recorded delivery cannot stand in for a lost seal at a restore cutoff or in hourly commitments", () => {
  const rows = idle.slice(0, -1);
  const partial = telemetryOf(rows);
  const delivery = {
    bucket: end - quarter,
    key: "a".repeat(64),
    digest: "c".repeat(64),
    state: "recorded" as const,
  };
  const lost = {
    ...partial,
    counts: { ...partial.counts, attempts: 1 },
    deliveries: [delivery],
  };
  const evidence = attest(lost, cutoff, coverage);
  assert.deepEqual(verifyTelemetry(pins, evidence, coverage, restored(lost)), {
    status: "hold",
    reasons: ["coverage_gap"],
  });
  assert.equal(
    committed({ trust, evidence, coverage }, now, start, end).size,
    0
  );

  const prior = attest(complete, cutoff, coverage);
  assert.deepEqual(verifyTelemetry(pins, prior, coverage, restored(complete)), {
    status: "evidence_matches",
  });
  const digests = committed(
    { trust, evidence: prior, coverage },
    now,
    start,
    end
  );
  assert.equal(digests.size, idle.length);
  assert.equal(matchedHours(start, digests, idle).length, idle.length);
  assert.equal(matchedHours(start, digests, rows).length, idle.length - 4);
});
