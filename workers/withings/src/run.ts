// One health pull's working state for one account: what it has read, how many requests it may
// still send, and where each sweep got to. The phases in phases.ts change it; pull.ts writes it
// out.
import type { HealthRecord, Window } from "health/contracts";

import type { SleepSummary } from "./answers.ts";
import { nameOf } from "./api.ts";
import type { Endpoint } from "./api.ts";
import { caughtUp, inTurn, SWEEPS } from "./cursor.ts";
import type { Place, Sweep, SweepKind } from "./cursor.ts";
import { dropAll } from "./mapping.ts";
import type { Dropped } from "./mapping.ts";
import type { Page } from "./reads.ts";
import type { settings } from "./settings.ts";

// The layer takes 5000 records a pull; a page that would pass this waits for the next pull.
const MOST_RECORDS = 4900;

/** A night waiting for its stages: its summary id and its day. */
export type Waiting = readonly [number, string];

export const newestFirst = (a: Waiting, b: Waiting) =>
  a[1] === b[1] ? b[0] - a[0] : b[1].localeCompare(a[1]);

const keyOf = (record: HealthRecord) =>
  record.type === "daily"
    ? `daily/${record.kind}/${record.date}/${record.origin?.device ?? ""}`
    : `${record.type}/${record.key}`;

export class Run {
  readonly records = new Map<string, HealthRecord>();
  /** Sleep summaries read in this pull, by id. */
  readonly memory = new Map<number, SleepSummary>();
  /** Nights waiting for their stages, by id, with their day. */
  readonly queue: Map<number, string>;
  readonly sweeps: Record<SweepKind, Sweep>;
  /** The sweeps that have caught up in this pull. */
  readonly swept = new Set<SweepKind>();
  readonly windows: Window[] = [];
  readonly requests: Record<string, number> = {};
  readonly nights = { refused: 0, staged: 0 };
  /** What this pull read and left out of the layer, counted by why. */
  readonly dropped: Dropped = new Map();
  /** The sweeps in the order this pull reads them. */
  readonly order: readonly SweepKind[];
  /** The account, by connect's name for it. */
  readonly account: string;
  readonly config: typeof settings.schema.Type;
  /** When the pull began, in milliseconds. */
  readonly nowMs: number;
  turn: number;
  private left: number;

  constructor(
    account: string,
    config: typeof settings.schema.Type,
    cursor: Place,
    nowMs: number
  ) {
    this.account = account;
    this.config = config;
    this.nowMs = nowMs;
    this.queue = new Map(cursor.nights);
    this.sweeps = { ...cursor.sweeps };
    this.turn = cursor.turn ?? 0;
    this.order = inTurn(cursor.turn);
    this.left = config.requestsPerPull;
  }

  get now(): number {
    return Math.floor(this.nowMs / 1000);
  }

  /** Whether more than `reserve` requests are left. */
  has(reserve = 0): boolean {
    return this.left > reserve;
  }

  spend(endpoint: Endpoint): void {
    this.left -= 1;
    const name = nameOf(endpoint);
    this.requests[name] = (this.requests[name] ?? 0) + 1;
  }

  /** Whether a page's records still fit in this pull's answer. */
  fits(page: Page): boolean {
    return (
      this.records.size +
        this.memory.size +
        page.records.length +
        page.nights.length <=
      MOST_RECORDS
    );
  }

  /**
   * How many more records this pull's answer can take. Nights are not records until their
   * stages are read, and those few fit in what MOST_RECORDS leaves below the layer's limit.
   */
  room(): number {
    return Math.max(0, MOST_RECORDS - this.records.size);
  }

  /** Keep a page's records, and its nights until their stages are read. */
  keep(page: Page): void {
    this.counted(page);
    for (const record of page.records) {
      this.hand(record);
    }
    for (const night of page.nights) {
      this.memory.set(night.id, night);
    }
  }

  /** Counts what a page held that the layer has no place for. */
  counted(page: Page): void {
    dropAll(this.dropped, page.dropped);
  }

  hand(record: HealthRecord): void {
    this.records.set(keyOf(record), record);
  }

  /** Sweeps with history still to page through; one merely not read this pull is not behind. */
  backlog(): SweepKind[] {
    return SWEEPS.filter((kind) => !caughtUp(this.sweeps[kind]));
  }

  waiting(): Waiting[] {
    return [...this.queue].toSorted(newestFirst);
  }

  /** Where this account goes on from next time. */
  place(): Place {
    return {
      nights: this.waiting(),
      sweeps: this.sweeps,
      turn: this.turn % SWEEPS.length,
    };
  }

  /** What the pull's wide event says: counts and names, never a value. */
  summary(from: string, more: boolean, accounts: number) {
    const handed = [...this.records.values()];
    return {
      accounts,
      cursor: from,
      dropped: Object.fromEntries(this.dropped),
      more,
      nights: { queued: this.queue.size, ...this.nights },
      records: Object.fromEntries(
        ["sample", "daily", "sleep", "workout"].map((type) => [
          type,
          handed.filter((record) => record.type === type).length,
        ])
      ),
      requests: this.requests,
      sweeps_behind: this.backlog(),
      windows: this.windows.map((window) => window.of),
    };
  }
}
