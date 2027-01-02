import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import { readStatus } from "../src/usage/history-status.ts";
import { readTotals } from "../src/usage/history-totals.ts";

/** Compare the trigger-maintained answers with the events after each change. */
export const assertTotals = (db: DatabaseSync, source: string) => {
  const status = readStatus(db, source, "UTC");
  const { totals } = readTotals(db, source);
  for (const kind of ["gateway", "import"] as const) {
    const actual = totals.find((row) => row.kind === kind);
    const counted = db
      .prepare(`
      SELECT count(*) AS rows, min(at) AS first, max(at) AS latest,
        count(*) FILTER (WHERE id LIKE 'gateway-ws:%' AND account = '' AND lab = 'codex') AS unattributed
      FROM events WHERE source = ? AND (id LIKE 'gateway-%') = ?
    `)
      .get(source, Number(kind === "gateway"));
    assert.ok(counted);
    assert.equal(actual?.rows ?? 0, counted.rows);
    assert.equal(actual?.latest ?? null, counted.latest);
    assert.equal(actual?.unattributed ?? 0, counted.unattributed);
    if (kind === "import") {
      assert.equal(actual?.first_import ?? null, counted.first);
      assert.equal(status.importedRows, counted.rows);
    } else {
      assert.equal(status.liveRows, counted.rows);
      assert.equal(
        status.unattributedChatGPTSince !== undefined,
        counted.unattributed !== 0
      );
    }
  }
  const months = db
    .prepare(`
    SELECT substr(day, 1, 7) AS month, count(*) AS rows FROM events
    WHERE source = ? GROUP BY month ORDER BY month
  `)
    .all(source);
  assert.deepEqual(
    status.rowsByMonth,
    months.map(({ month, rows }) => ({ month, rows }))
  );
  assert.equal(
    status.rows,
    months.reduce((n, month) => n + Number(month.rows), 0)
  );
};
