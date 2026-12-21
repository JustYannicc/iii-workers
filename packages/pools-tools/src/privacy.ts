import { createHmac, randomBytes } from "node:crypto";

import type { Counter } from "./catalog.ts";
import { compareActions, summarizeWeek } from "./report.ts";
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
  return {
    add(caller: string, row: Counter) {
      all.add(caller);
      const errors = row.failures ?? 0;
      if (errors > 0) {
        failed.add(caller);
      }
      if (row.failures !== undefined && row.count > errors) {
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
        // Missing evidence counts toward neither side. Even a measured
        // zero must look like one or two people reporting that outcome.
        outcomesSafe: failed.safe() && succeeded.safe(),
      };
    },
  };
};

// A returning person can get a new ID. Only compare callers within one
// directory snapshot. Keep up to eight snapshots per action, without eviction.
const directoryLimit = 8;

const actionTotals = () => {
  const groups = new Map<string, ReturnType<typeof bucket>>();
  return {
    add(directory: string, caller: string, row: Counter) {
      let group = groups.get(directory);
      if (!group) {
        if (groups.size >= directoryLimit) {
          return;
        }
        group = bucket();
        groups.set(directory, group);
      }
      group.add(caller, row);
    },
    read() {
      let count = 0;
      let failures = 0;
      for (const group of groups.values()) {
        const part = group.read();
        if (part.safe) {
          count += part.count;
          if (part.outcomesSafe) {
            failures += part.failures;
          }
        }
      }
      return { count, failures: failures || null };
    },
  };
};

export const aggregate = (week: string) => {
  const cells = new Map<
    string,
    {
      connector: string;
      action: string;
      totals: ReturnType<typeof actionTotals>;
    }
  >();
  return {
    add(caller: string, row: Counter, directory: string) {
      const { connector, action } = row;
      const key = `${connector}/${action}`;
      const cell = cells.get(key) ?? {
        connector,
        action,
        totals: actionTotals(),
      };
      cells.set(key, cell);
      cell.totals.add(directory, caller, row);
    },
    release(): ToolWeek | undefined {
      const actions = [...cells.values()]
        .flatMap(({ action, connector, totals }) => {
          const part = totals.read();
          return part.count > 0 ? [{ connector, action, ...part }] : [];
        })
        .toSorted(compareActions);
      return summarizeWeek(week, actions);
    },
  };
};
