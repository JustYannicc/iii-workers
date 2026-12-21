import { writerConditions, writerFaults } from "gateway/managed";
import type { WriterCondition, WriterFault } from "gateway/managed";

import { signalPublisher } from "./signal-publisher.ts";

interface Supervision {
  readonly runSequence: number;
  readonly launchOrdinal: number;
}
interface FirstFault {
  readonly code: WriterFault;
  readonly at: number;
}
interface Row {
  readonly code: WriterCondition;
  lastAt: number;
  observedAt: number;
  count: number;
  current: boolean;
}
interface Snapshot {
  readonly version: 1;
  readonly source: "writer";
  readonly runSequence: number | null;
  readonly launchOrdinal: number | null;
  readonly generation: number | null;
  readonly startedAt: number;
  readonly checkedAt: number;
  readonly sequence: number;
  readonly firstFault: FirstFault | null;
  readonly stopRequested: boolean;
  readonly rows: readonly Row[];
}

const inventoryStates = [
  "scheduled_inventory_available",
  "scheduled_inventory_unavailable",
  "scheduled_inventory_skipped",
] as const satisfies readonly WriterCondition[];
const samplingStates = [
  "sampling_off",
  "sampling_snapshot_only",
  "sampling_expected",
] as const satisfies readonly WriterCondition[];
const reconciliationStates = [
  "reconciliation_required_codex",
  "reconciliation_required_claude",
  "reconciliation_required_gemini_api",
] as const satisfies readonly WriterCondition[];
// A member of a group replaces the previous state of that group.
// Reconciliation is independent for each provider. Other codes are events.
const groups: readonly (readonly WriterCondition[])[] = [
  inventoryStates,
  samplingStates,
  ...reconciliationStates.map((code) => [code]),
];
const groupFor = new Map<WriterCondition, readonly WriterCondition[]>();
for (const group of groups) {
  for (const code of group) {
    groupFor.set(code, group);
  }
}
const validPositiveInteger = (value: number) =>
  Number.isSafeInteger(value) && value > 0;
const validSupervision = (
  value: Supervision | undefined
): value is Supervision =>
  value !== undefined &&
  validPositiveInteger(value.runSequence) &&
  Number.isSafeInteger(value.launchOrdinal) &&
  value.launchOrdinal >= 0;
const increment = (value: number) =>
  value < Number.MAX_SAFE_INTEGER ? value + 1 : value;

/** Records a bounded private status snapshot without doing I/O in callers. */
export const writerSignals = (
  file: string | undefined,
  supervision?: Supervision
) => {
  const startedAt = Date.now();
  const { runSequence, launchOrdinal } = validSupervision(supervision)
    ? supervision
    : { runSequence: null, launchOrdinal: null };
  const rows = new Map<WriterCondition, Row>();
  for (const code of writerConditions) {
    rows.set(code, {
      code,
      lastAt: 0,
      observedAt: 0,
      count: 0,
      current: false,
    });
  }
  let generation: number | null = null;
  let firstFault: FirstFault | null = null;
  let stopRequested = false;
  let sequence = 1;
  let lastClock = startedAt;
  let clockReversed = !validPositiveInteger(startedAt);
  let closeComplete = false;
  let closePromise: Promise<void> | undefined;

  // All timestamps come through this clock. A backwards jump makes
  // ordering ambiguous. Leave the previous file to age out.
  const time = () => {
    const at = Date.now();
    if (!validPositiveInteger(at) || at < lastClock) {
      clockReversed = true;
    }
    lastClock = at;
    return at;
  };

  const snapshot = (): Snapshot | undefined => {
    const checkedAt = time();
    if (clockReversed) {
      return;
    }
    return {
      version: 1,
      source: "writer",
      runSequence,
      launchOrdinal,
      generation,
      startedAt,
      checkedAt,
      sequence,
      firstFault,
      stopRequested,
      rows: [...rows.values()].filter((row) => row.count > 0),
    };
  };

  const publisher = signalPublisher(
    file,
    snapshot,
    () => sequence,
    () => {
      sequence = increment(sequence);
    }
  );
  const changed = () => {
    sequence = increment(sequence);
    publisher.dirty();
  };
  return {
    generation(value: number) {
      if (closePromise || generation !== null || !validPositiveInteger(value)) {
        return;
      }
      generation = value;
      changed();
    },
    faulted: () => firstFault !== null,
    fault(code: WriterFault) {
      if (
        closeComplete ||
        firstFault !== null ||
        !writerFaults.includes(code)
      ) {
        return false;
      }
      firstFault = { code, at: time() };
      changed();
      return true;
    },
    record(code: WriterCondition) {
      const row = rows.get(code);
      if (closePromise || row === undefined) {
        return;
      }
      const at = time();
      row.observedAt = at;
      if (!row.current) {
        row.lastAt = at;
        row.count = increment(row.count);
        const group = groupFor.get(code);
        if (group) {
          for (const member of group) {
            const other = rows.get(member);
            if (other) {
              other.current = other === row;
            }
          }
        }
      }
      changed();
    },
    requestStop() {
      if (closeComplete || stopRequested) {
        return;
      }
      stopRequested = true;
      changed();
    },
    async close() {
      closePromise ??= publisher.close().finally(() => {
        closeComplete = true;
      });
      await closePromise;
    },
  };
};
