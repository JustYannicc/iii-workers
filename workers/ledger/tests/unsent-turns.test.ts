import assert from "node:assert/strict";

import { test } from "vitest";

import { accumulate, empty, totals } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";

const count = (status: Turn["status"], final: boolean) => {
  const summary = empty();
  const turn: Turn = {
    team: "example",
    provider: "one",
    model: "small",
    bucket: quarter,
    status,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    latencyMs: 100,
    waitMs: 100,
    generationMs: null,
    peakStreams: null,
    final,
    actualUsd: 0,
  };
  accumulate(summary, { turn, estimate: 0, cost: null, stale: false });
  const { requests, failures, blocked, throttles, errorRate, ...rest } =
    totals(summary);
  const { attempts, input, output, actualUsd } = rest;
  return {
    counters: { requests, failures, blocked, throttles, errorRate },
    usage: { attempts, input, output, actualUsd },
  };
};

const unused = { attempts: 1, input: 0, output: 0, actualUsd: 0 };

// The writer records a quota refusal as denied and an unreadable inventory
// as failed. Neither was sent. Watch's failure rate is failures over requests.
test("both kinds of unsent turn have no usage and the same failure rate", () => {
  const denied = count("denied", true);
  const failed = count("failed", true);
  assert.deepEqual(denied.usage, unused);
  assert.deepEqual(failed.usage, unused);
  assert.deepEqual(failed.counters, {
    requests: 1,
    failures: 1,
    blocked: 0,
    throttles: 0,
    errorRate: 1,
  });
  // Only a quota decision is also blocked demand.
  assert.deepEqual(denied.counters, { ...failed.counters, blocked: 1 });
});

test("a refusal another account made good counts no request, failure or throttle", () => {
  const { counters, usage } = count("denied", false);
  assert.deepEqual(usage, unused);
  assert.deepEqual(counters, {
    requests: 0,
    failures: 0,
    blocked: 0,
    throttles: 0,
    errorRate: null,
  });
});
