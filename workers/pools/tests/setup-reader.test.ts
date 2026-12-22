import assert from "node:assert/strict";

import { quarter } from "ledger/contracts";
import type { Interval } from "ledger/testing";
import { test } from "vitest";

import { empty } from "../../ledger/src/aggregate.ts";
import { restartReport, restartWindow } from "./setup-reader.ts";

const from = Date.parse("2026-01-01T00:00:00Z");
const to = Date.parse("2026-01-02T00:00:00Z");
const gap = to - quarter;
const rows = new Map<number, Interval>();
for (let bucket = from; bucket < gap; bucket += quarter) {
  rows.set(bucket, {
    certificate: {
      bucket,
      poolSafe: bucket === from,
      teams: [],
      witnessVersion: 1,
    },
    cells:
      bucket === from
        ? [
            {
              provider: "example",
              model: "basic",
              team: "blue",
              measuredTokens: 303,
              summary: {
                ...empty(),
                attempts: 3,
                requests: 3,
                input: 300,
                output: 3,
              },
            },
          ]
        : [],
  });
}

test.each([
  "00:00:00",
  "00:36:00",
  "01:04:59.999",
  "01:05:00",
  "12:00:00",
  "23:59:59.999",
])(
  "restart reader at %s UTC needs loss coverage for the released day",
  (time) => {
    const window = restartWindow(Date.parse(`2026-01-03T${time}Z`));
    assert.equal(window.releasedTo, to);
    const report = restartReport(window, { rows, lost: new Set([gap]) });
    assert.equal(report.from, from);
    assert.equal(report.to, to);
    assert.equal(report.state, "complete");
    assert.deepEqual(report.pool, { tokens: 303 });
    const uncovered = restartReport(window, { rows, lost: new Set() });
    assert.equal(uncovered.state, "missing");
    assert.equal(uncovered.pool, null);
  }
);
