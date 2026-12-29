import { writerConditions, writerFaults } from "gateway/managed";
import type {
  AccountOut,
  LeftOut,
  MissedReason,
  OutsideWord,
  OwnRefusal,
  RenewalTrouble,
  AnswersWord,
  SilentPage,
  StoreState,
  TeamAvailability,
  UsageCheck,
  WriterCondition,
  WriterFault,
} from "gateway/managed";

import { signalPublisher } from "./signal-publisher.ts";
import { usageHistory } from "./usage-shape.ts";
import { toleranceMs, writerClock } from "./writer-clock.ts";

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
  readonly freshnessDeadlineAt: number | null;
  readonly rows: readonly Row[];
}

// State groups are mirrored in the Python reader's closed validator.
const stateGroups = [
  [
    "scheduled_inventory_available",
    "scheduled_inventory_unavailable",
    "scheduled_inventory_skipped",
  ],
  [
    "sampling_off",
    "sampling_snapshot_only",
    "sampling_expected",
    "sampling_mode_unconfirmed",
  ],
  ["reconciliation_required_codex"],
  ["reconciliation_required_claude"],
  ["reconciliation_required_gemini_api"],
  [
    "sampler_starting",
    "sampler_started",
    "sampler_restarted",
    "sampler_waiting",
    "sampler_sampling",
    "sampler_spawn_failed",
    "sampler_thread_stopped",
  ],
  [
    "snapshot_not_ready",
    "snapshot_disabled_or_unavailable",
    "inventory_unavailable",
    "capture_unconfirmed",
    "recorded",
  ],
  ["quota_policy_permission_denied", "quota_policy_authorized"],
  ["current", "expires_soon", "expired", "not_yet_valid", "invalid"],
] as const satisfies readonly (readonly WriterCondition[])[];
const groups: readonly (readonly WriterCondition[])[] = stateGroups;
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

// Without a newer answer nobody knows whether it is still away. The route
// worker can take thirty seconds for one.
const outsideMs = 40_000;

// What a companion file must share with the snapshot it belongs to.
interface Binding extends Pick<
  Snapshot,
  | "runSequence"
  | "launchOrdinal"
  | "generation"
  | "startedAt"
  | "sequence"
  | "checkedAt"
> {
  readonly version: number;
  readonly observedAt: number | undefined;
}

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
  let freshnessDeadlineAt: number | null = null;
  let sequence = 1;
  // The time of the last report. No later report may fall below it.
  let reported = startedAt;
  // The newest time in a row.
  let newest = startedAt;
  let closeComplete = false;
  let closePromise: Promise<void> | undefined;

  let store: { readonly state: StoreState; readonly since: number } | undefined;
  let missed:
    | { readonly reason: MissedReason; readonly at: number }
    | undefined;
  let outside:
    | {
        readonly state: OutsideWord | "clear";
        readonly since: number;
        readonly told: number;
      }
    | undefined;
  let renewals: readonly RenewalTrouble[] | null | undefined;
  let leftOut: LeftOut | undefined;
  let accountsOut: readonly AccountOut[] | null | undefined;
  let usagePages: readonly SilentPage[] | undefined;
  let answers: readonly AnswersWord[] | undefined;
  let ownRefusals: (() => readonly OwnRefusal[]) | undefined;
  const usage = usageHistory();
  let observation = 0;
  let sample:
    | {
        value: TeamAvailability;
        current: () => boolean;
        confirmation: BigInt64Array<SharedArrayBuffer> | undefined;
      }
    | undefined;

  // A step back would make every reading look younger than it is, so the
  // readings go back with the clock. The start and the first fault stay: the
  // supervisor knows this writer by them. Nothing goes forwards, because a host
  // that slept has really let the readings get old.
  const time = writerClock((step) => {
    // Both hold a time of the clock before. The next lease confirmation and
    // the next inventory bring new ones.
    freshnessDeadlineAt = null;
    observation = increment(observation);
    sample = undefined;
    if (step > 0) {
      return;
    }
    const back = (at: number) => Math.max(startedAt, at + step);
    for (const row of rows.values()) {
      if (
        row.code.startsWith("scheduled_inventory_") &&
        row.observedAt + step < startedAt
      ) {
        // No time in this report can say how old that reading is.
        row.count = 0;
        row.current = false;
      }
      row.lastAt = back(row.lastAt);
      row.observedAt = back(row.observedAt);
    }
    newest = back(newest);
    store &&= { ...store, since: back(store.since) };
    missed &&= { ...missed, at: back(missed.at) };
  });

  // Events keep their order, also across a step too small to be noticed.
  const stamp = () => {
    newest = Math.max(time(), newest);
    return newest;
  };

  // How far the clock is behind what the report says already.
  const behind = (at: number) => Math.max(reported, newest) - at;

  // Readers take a report by its time. While the clock is behind, the previous
  // file stays, and this one waits until the clock has passed it.
  const snapshot = (): Snapshot | undefined => {
    const checkedAt = time();
    if (behind(checkedAt) > 0) {
      return;
    }
    reported = checkedAt;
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
      freshnessDeadlineAt,
      rows: [...rows.values()].filter((row) => row.count > 0),
    };
  };

  // Bound to this launch and to the kernel's monotonic clock instead of the
  // snapshot, which waits while the wall clock is behind.
  const publishedOutside = () => {
    if (!outside) {
      return;
    }
    const known =
      !firstFault &&
      !stopRequested &&
      performance.now() - outside.told <= outsideMs;
    return JSON.stringify({
      version: 1,
      runSequence,
      launchOrdinal,
      generation,
      state: known ? outside.state : "clear",
      since: outside.since,
      at: Number(process.hrtime.bigint() / 1_000_000n),
    });
  };
  // What only holds together with the inventory it came from.
  const observed = (binding: Binding) => {
    const check = usage.snapshot();
    return {
      ...(check && { usageCheck: JSON.stringify({ ...binding, ...check }) }),
      // Null says that this writer knows of the list and can't fill it now.
      ...(renewals !== undefined && {
        renewals: JSON.stringify({ ...binding, accounts: renewals }),
      }),
      ...(leftOut && {
        leftOut: JSON.stringify({ ...binding, ...leftOut }),
      }),
      ...(accountsOut !== undefined && {
        accountsOut: JSON.stringify({ ...binding, accounts: accountsOut }),
      }),
      ...(usagePages && {
        usagePages: JSON.stringify({ ...binding, accounts: usagePages }),
      }),
      ...(answers && {
        answers: JSON.stringify({ ...binding, accounts: answers }),
      }),
    };
  };
  const publication = () => {
    const away = publishedOutside();
    const named = away === undefined ? undefined : { outside: away };
    const writer = snapshot();
    if (!writer) {
      return named;
    }
    const row = rows.get("scheduled_inventory_available");
    const binding = {
      version: 1,
      runSequence,
      launchOrdinal,
      generation,
      startedAt,
      sequence: writer.sequence,
      checkedAt: writer.checkedAt,
      observedAt: row?.observedAt,
    };
    const { observedAt: _observedAt, ...publicationId } = binding;
    const files = {
      writer,
      ...(store && {
        secretStore: JSON.stringify({ ...publicationId, ...store }),
      }),
      ...(missed && {
        missed: JSON.stringify({ ...publicationId, ...missed }),
      }),
      ...(ownRefusals && {
        ownRefusals: JSON.stringify({ ...publicationId, keys: ownRefusals() }),
      }),
      ...named,
      ...(row?.current === true && observed(binding)),
    };
    if (
      !sample ||
      row?.current !== true ||
      firstFault ||
      stopRequested ||
      writer.freshnessDeadlineAt === null ||
      !sample.current() ||
      sample.value.until <= writer.checkedAt
    ) {
      sample = undefined;
      return files;
    }
    // A paused writer stops admitting before its process watchdog fires.
    // Project the same monotonic proof used by admission on every publication.
    const until = Math.min(
      sample.value.until,
      writer.freshnessDeadlineAt,
      sample.confirmation
        ? writer.checkedAt +
            Math.floor(
              Number(
                Atomics.load(sample.confirmation, 0) - process.hrtime.bigint()
              ) / 1_000_000
            )
        : Infinity
    );
    if (until <= writer.checkedAt) {
      return files;
    }
    return {
      ...files,
      availability: JSON.stringify({
        ...binding,
        reason: sample.value.reason,
        until,
      }),
    };
  };
  const publisher = signalPublisher(
    file,
    publication,
    () => sequence,
    () => {
      sequence = increment(sequence);
    },
    () => behind(time())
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
    declare: (deadlineAt: number) => {
      if (closePromise) {
        return;
      }
      // A step noticed only later would take this deadline for an old one.
      time();
      freshnessDeadlineAt = validPositiveInteger(deadlineAt)
        ? deadlineAt
        : null;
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
      reported = Math.max(stamp(), reported);
      firstFault = { code, at: reported };
      changed();
      return true;
    },
    ...(file !== undefined &&
      runSequence !== null && {
        invalidateAvailability: () => {
          observation = increment(observation);
          sample = undefined;
          changed();
        },
        beginAvailability: (
          current: () => boolean,
          confirmation?: BigInt64Array<SharedArrayBuffer>
        ) => {
          const id = observation;
          return (value: TeamAvailability) => {
            if (
              id === observation &&
              !closePromise &&
              generation !== null &&
              current()
            ) {
              sample = { value, current, confirmation };
              changed();
            }
          };
        },
      }),
    secretStore(state: StoreState) {
      // Told on every look. Only a change is news, and dates the state.
      if (closePromise || store?.state === state) {
        return;
      }
      store = { state, since: stamp() };
      changed();
    },
    // Told right before the inventory is recorded, which publishes it.
    missed(reason: MissedReason) {
      if (!closePromise) {
        missed = { reason, at: stamp() };
      }
    },
    renewals(accounts: readonly RenewalTrouble[] | null | undefined) {
      renewals = accounts;
    },
    leftOut(what: LeftOut | undefined) {
      leftOut = what;
    },
    accountsOut(accounts: readonly AccountOut[] | null | undefined) {
      accountsOut = accounts;
    },
    usagePages(pages: readonly SilentPage[] | undefined) {
      usagePages = pages;
    },
    answers(words: readonly AnswersWord[] | undefined) {
      answers = words;
    },
    // Read with every publication, so nothing here waits for a refusal.
    ownRefusals(read: () => readonly OwnRefusal[]) {
      ownRefusals = read;
    },
    outside(what: OutsideWord | undefined) {
      if (closePromise || (what === undefined && outside === undefined)) {
        return;
      }
      const state = what ?? "clear";
      const before = outside?.state === "clear" ? undefined : outside;
      const told = performance.now();
      // An open question does not take back the last answer.
      if (
        state === "checking" &&
        before !== undefined &&
        before.state !== "checking" &&
        told - before.told <= outsideMs
      ) {
        return;
      }
      const same = outside?.state === state;
      outside = { state, since: before?.since ?? Date.now(), told };
      if (!same) {
        changed();
      }
    },
    record(code: WriterCondition, check?: UsageCheck) {
      const row = rows.get(code);
      if (closePromise || row === undefined) {
        return;
      }
      if (code.startsWith("scheduled_inventory_")) {
        usage.observe(
          code === "scheduled_inventory_available" ? check : undefined
        );
        observation = increment(observation);
        sample = undefined;
        if (startedAt - time() > toleranceMs) {
          // Dated at the start, this reading would soon look younger than it
          // is. The step has taken the one before it out already.
          changed();
          return;
        }
      }
      const at = stamp();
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
