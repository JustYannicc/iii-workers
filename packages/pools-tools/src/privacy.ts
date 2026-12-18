import { createHmac, randomBytes } from "node:crypto";

import type { Counter } from "./catalog.ts";
import type { ToolWeek } from "./report.ts";

// Occupancy is a lower bound on distinct callers. Each caller sets exactly one
// bin per trial. Collisions can only *withhold* a release. Stop at three,
// erase the sketch and never serialize it, the salt or a caller digest.
const threshold = () => {
  const salt = randomBytes(32);
  const occupied = Array.from({ length: 32 }, () => new Set<number>());
  let safe = false;
  return {
    safe: () => safe,
    add(caller: string) {
      if (safe) {
        return;
      }
      const sample = createHmac("sha256", salt).update(caller).digest();
      for (const [i, value] of occupied.entries()) {
        value.add(sample.readUInt8(i) % 8);
        if (value.size >= 3) {
          safe = true;
          occupied.length = 0;
          salt.fill(0);
          break;
        }
      }
      sample.fill(0);
    },
  };
};

const bucket = () => {
  const all = threshold();
  const failed = threshold();
  const succeeded = threshold();
  let count = 0;
  let failures = 0;
  let complete = true;
  return {
    add(caller: string, row: Counter) {
      all.add(caller);
      complete &&= row.failures !== undefined;
      const errors = row.failures ?? 0;
      if (errors > 0) {
        failed.add(caller);
      }
      if (row.count > errors) {
        succeeded.add(caller);
      }
      count += row.count;
      failures += errors;
    },
    read() {
      return {
        count,
        failures,
        safe: all.safe(),
        outcomesSafe:
          complete &&
          (failures === 0 || failed.safe()) &&
          (count === failures || succeeded.safe()),
      };
    },
  };
};

export const aggregate = (week: string) => {
  const pool = bucket();
  const cells = new Map<
    string,
    { connector: string; action: string; totals: ReturnType<typeof bucket> }
  >();
  return {
    add(caller: string, row: Counter) {
      const { connector, action } = row;
      const key = `${connector}/${action}`;
      const cell = cells.get(key) ?? { connector, action, totals: bucket() };
      cells.set(key, cell);
      pool.add(caller, row);
      cell.totals.add(caller, row);
    },
    release(): ToolWeek | undefined {
      const totals = pool.read();
      if (!totals.safe || !Number.isSafeInteger(totals.count)) {
        return;
      }
      const rows = [...cells.values()].map(
        ({ action, connector, totals: cell }) => ({
          action,
          connector,
          ...cell.read(),
        })
      );
      // All counts, including the unnamed remainder, must qualify before
      // showing any action or recognition coverage.
      if (!rows.every((row) => row.safe)) {
        return {
          week,
          count: totals.count,
          failures: null,
          recognized: null,
          actions: [],
        };
      }
      // A weekly total could reveal a hidden outcome by subtraction. A
      // named action's own split does not depend on any other outcome.
      const publishFailures = rows.every((row) => row.outcomesSafe);
      const recognized = rows.filter((row) => row.connector !== "unknown");
      const actions = recognized
        .map((row) => ({
          connector: row.connector,
          action: row.action,
          count: row.count,
          failures: row.outcomesSafe ? row.failures : null,
        }))
        .toSorted(
          (a, b) =>
            a.connector.localeCompare(b.connector) ||
            a.action.localeCompare(b.action)
        );
      return {
        week,
        count: totals.count,
        failures: publishFailures ? totals.failures : null,
        recognized: actions.reduce((sum, row) => sum + row.count, 0),
        actions,
      };
    },
  };
};
