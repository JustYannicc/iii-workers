// What the recorder does with records, without the engine around it: take one in, write what
// waits, remove what the limits no longer allow, and count all of it. Plain and synchronous, so
// taking a record is a push onto a list and nothing here can make the engine wait.
import type { KeyObject } from "node:crypto";

import { fieldMatcher } from "./facts.ts";
import { wideEventOf } from "./record.ts";
import type { Incoming, Writer } from "./writer.ts";

/** The settings the recorder follows; the worker's settings hold them (settings.ts). */
export interface RecorderSettings {
  readonly catchUp: boolean;
  readonly maxMegabytes: number;
  readonly neverStore: readonly string[];
  readonly record: boolean;
  readonly retentionDays: number;
}

/** What the recorder has done since it started. */
export interface Counts {
  readonly state: "starting" | "recording" | "paused";
  /** Unix milliseconds. */
  readonly since: number;
  /** Records the engine delivered. */
  readonly received: number;
  readonly stored: number;
  readonly duplicates: number;
  /** Records that were not kept: not readable as a wide event, or the worker's own. */
  readonly skipped: number;
  /** Events that arrived and were not stored: too many waiting, or the store refused them. */
  readonly dropped: number;
  /** Events removed for being older or more than the limits allow. */
  readonly removed: number;
  /** Events found in the engine's recent logs that had not arrived live. */
  readonly caughtUp: number;
  readonly waiting: number;
  readonly lastStored: number | undefined;
  /** What the engine did not deliver, by its reason. */
  readonly engineDropped: Record<string, number> | undefined;
}

// Events written per transaction.
const BATCH = 500;
// More waiting than this is not kept: the newest are dropped and counted.
const MAX_WAITING = 20_000;
// Events removed per transaction when the store is over a limit, and transactions per round.
const PRUNE_BATCH = 250;
const PRUNE_ROUNDS = 8;
const DAY_MS = 86_400_000;
// Freed space goes back to the disk once this much of it has gathered.
const SPARE_BYTES = 64 * 1024 * 1024;

/** Say something on the worker's output: the recorder leaves no wide events to say it on. */
export const say = (message: string): void => {
  console.error(
    process.env.EVENTS_MODE === "admin-only"
      ? "[events] administrative recorder warning"
      : `[events] ${message}`
  );
};

/** An error by its name and code: its message can hold what an event did. */
const describe = (error: unknown) => {
  if (!(error instanceof Error)) {
    return "not an Error";
  }
  return "code" in error ? `${error.name} (${String(error.code)})` : error.name;
};

const total = (counted: Record<string, number> | undefined) => {
  let sum = 0;
  for (const count of Object.values(counted ?? {})) {
    sum += count;
  }
  return sum;
};

/**
 * `own` is the worker's own name: its events (one per search, with what was searched for on it)
 * are not stored, so a search never finds earlier searches.
 */
export const makeIntake = (
  writer: Writer,
  {
    now,
    adminKey,
    own,
    settings,
  }: {
    readonly adminKey?: KeyObject | undefined;
    readonly settings: () => RecorderSettings;
    readonly now: () => number;
    readonly own?: string;
  }
) => {
  const waiting: Incoming[] = [];
  const counts = {
    caughtUp: 0,
    dropped: 0,
    duplicates: 0,
    received: 0,
    removed: 0,
    skipped: 0,
    stored: 0,
  };
  const since = now();
  let lastStored: number | undefined;
  let engineDropped: Record<string, number> | undefined;
  let observing = false;

  // The never-stored patterns compiled, until the setting changes.
  let compiled = {
    drop: fieldMatcher(settings().neverStore),
    from: settings().neverStore,
  };
  const neverStored = () => {
    const patterns = settings().neverStore;
    if (patterns !== compiled.from) {
      compiled = { drop: fieldMatcher(patterns), from: patterns };
    }
    return compiled.drop;
  };

  const rules = () => ({
    adminKey,
    neverStored: neverStored(),
    now: now(),
    own,
  });

  /** Write `events`; a store that refuses them loses them, and says so. */
  const write = (events: readonly Incoming[]): number => {
    try {
      const { duplicates, stored } = writer.insert(events);
      counts.duplicates += duplicates;
      counts.stored += stored;
      if (stored > 0) {
        lastStored = now();
      }
      return stored;
    } catch (error) {
      counts.dropped += events.length;
      say(`${events.length} events not stored: ${describe(error)}`);
      return 0;
    }
  };

  return {
    /** Take one record the engine delivered: never waits, never fails. */
    accept: (record: unknown): void => {
      counts.received += 1;
      if (!settings().record) {
        return;
      }
      const event = wideEventOf(record, rules());
      if (typeof event === "string") {
        counts.skipped += 1;
      } else if (waiting.length >= MAX_WAITING) {
        counts.dropped += 1;
      } else {
        waiting.push(event);
      }
    },
    /** Store the wide events among `records` (the engine's recent logs) that are not held yet. */
    catchUp: (records: readonly unknown[]): void => {
      const events: Incoming[] = [];
      for (const record of records) {
        const event = wideEventOf(record, rules());
        if (event === "unreadable") {
          counts.skipped += 1;
        } else if (typeof event !== "string") {
          events.push(event);
        }
      }
      for (let at = 0; at < events.length; at += BATCH) {
        counts.caughtUp += write(events.slice(at, at + BATCH));
      }
    },
    counts: (): Counts => {
      let state: Counts["state"] = observing ? "recording" : "starting";
      if (!settings().record) {
        state = "paused";
      }
      return {
        ...counts,
        engineDropped,
        lastStored,
        since,
        state,
        waiting: waiting.length,
      };
    },
    /** Write one batch of what waits; true when more is waiting. */
    flush: (): boolean => {
      const batch = waiting.splice(0, BATCH);
      if (batch.length > 0) {
        write(batch);
      }
      return waiting.length > 0;
    },
    /** Remove a bounded amount of what is too old or too much; true when more is over. */
    prune: (): boolean => {
      const { maxMegabytes, retentionDays } = settings();
      const tooOld = now() - retentionDays * DAY_MS;
      const maxBytes = maxMegabytes * 1024 * 1024;
      try {
        for (let round = 0; round < PRUNE_ROUNDS; round += 1) {
          const removed =
            writer.removeOldest(PRUNE_BATCH, tooOld) +
            (writer.used() > maxBytes ? writer.removeOldest(PRUNE_BATCH) : 0);
          counts.removed += removed;
          if (removed === 0) {
            if (writer.spare() > SPARE_BYTES) {
              writer.release(SPARE_BYTES);
            }
            return false;
          }
        }
        return true;
      } catch (error) {
        say(`could not remove old events: ${describe(error)}`);
        return false;
      }
    },
    /** What the engine reports it did not deliver; true when that grew since it was last told. */
    setEngineDropped: (dropped: Record<string, number>): boolean => {
      const grew = total(dropped) > total(engineDropped);
      engineDropped = dropped;
      return grew;
    },
    setObserving: (): void => {
      observing = true;
    },
  };
};

export type Intake = ReturnType<typeof makeIntake>;
