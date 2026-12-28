// When a vendor's accounts run dry at the pace they are being used. Pure: samples of each account's
// longest window in, a time out. The pace is how fast the accounts' used share has grown over the
// last hours, summed over the vendor's accounts; the runway plays the remaining share forward at
// that pace, giving back an account's used share when its window resets.
import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { SpeedSample } from "./personal-speed.ts";
import { isSameWindow } from "./same-reset.ts";

const QuotaWindow = Schema.Struct({
  minutes: Schema.optionalKey(Schema.Finite),
  resetsAt: Schema.optionalKey(Schema.String),
  usedPercent: Schema.Finite,
});

/** One account at one sample: its longest window's used share and when that window resets. */
export const SampledAccountSchema = Schema.Struct({
  available: Schema.Boolean,
  index: Schema.String,
  kind: Schema.String,
  label: Schema.String,
  /**
   * Not counted for the notice: nobody can use it until a person acts (turned off, or down for a
   * reason that is no limit), or another account stands for the same subscription.
   */
  out: Schema.optionalKey(Schema.Literal(true)),
  /** The longest limit and the five hours below it, whichever window the runway reads. */
  quota: Schema.optionalKey(
    Schema.Struct({
      long: Schema.optionalKey(QuotaWindow),
      session: Schema.optionalKey(QuotaWindow),
    })
  ),
  resetsAt: Schema.optionalKey(Schema.String),
  usedPercent: Schema.optionalKey(Schema.Finite),
});
export type SampledAccount = typeof SampledAccountSchema.Type;

/** Every account of one instance at one time (milliseconds since the epoch). */
export const CapacitySampleSchema = Schema.Struct({
  accounts: Schema.Array(SampledAccountSchema),
  meters: Schema.optionalKey(Schema.Array(SpeedSample)),
  at: Schema.Finite,
});
export type CapacitySample = typeof CapacitySampleSchema.Type;

const HOUR_MS = 3_600_000;
/** Fewer minutes of samples than this say nothing about a pace. */
const MIN_SPAN_MS = 20 * 60_000;
/** Beyond this the runway is "lasts": more than the windows can be read ahead. */
const HORIZON_MS = 14 * 24 * HOUR_MS;

export interface Runway {
  readonly kind: string;
  readonly status: "runs-dry" | "lasts" | "unknown";
  readonly reason?: string;
  /** Percentage points of one account's window used per hour, over all of the vendor's accounts. */
  readonly pacePercentPerHour?: number;
  readonly paceHours: number;
  readonly samples: number;
  /** Whole accounts' worth left now, in percentage points (100 is one account). */
  readonly leftPercent: number;
  readonly dryAt?: string;
  readonly backAt?: string;
  readonly accounts: readonly {
    readonly label: string;
    readonly available: boolean;
    readonly usedPercent?: number;
    readonly resetsAt?: string;
  }[];
}

const growth = (
  before: SampledAccount | undefined,
  after: SampledAccount
): number => {
  if (
    before?.usedPercent === undefined ||
    after.usedPercent === undefined ||
    !isSameWindow(before.resetsAt, after.resetsAt)
  ) {
    return 0;
  }
  return Math.max(0, after.usedPercent - before.usedPercent);
};

/** The used share's growth per hour over the samples, summed over the vendor's accounts. */
export const paceOf = (samples: readonly CapacitySample[], kind: string) => {
  const ordered = samples.toSorted((a, b) => a.at - b.at);
  const [first] = ordered;
  const last = ordered.at(-1);
  if (
    first === undefined ||
    last === undefined ||
    last.at - first.at < MIN_SPAN_MS
  ) {
    return;
  }
  let grown = 0;
  for (let i = 1; i < ordered.length; i += 1) {
    const before = new Map(
      (ordered[i - 1]?.accounts ?? [])
        .filter((account) => account.kind === kind)
        .map((account) => [account.index, account])
    );
    for (const account of ordered[i]?.accounts ?? []) {
      if (account.kind === kind) {
        grown += growth(before.get(account.index), account);
      }
    }
  }
  return grown / ((last.at - first.at) / HOUR_MS);
};

/** What is left of an account now: nothing while it is not available. */
const leftOf = (account: SampledAccount) =>
  account.available ? Math.max(0, 100 - (account.usedPercent ?? 100)) : 0;

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * When the vendor's accounts run dry at the recent pace: the share left now is used up at that
 * pace, and each window that resets before then gives its used share back. `paceHours` of samples
 * before `now` are read.
 */
export const runwayOf = (
  samples: readonly CapacitySample[],
  kind: string,
  now: number,
  paceHours: number
): Runway => {
  const recent = samples.filter(
    (sample) => sample.at <= now && sample.at >= now - paceHours * HOUR_MS
  );
  const newestFirst = samples
    .filter((sample) => sample.at <= now)
    .toSorted((a, b) => b.at - a.at);
  const [latest] = newestFirst;
  const accounts = (latest?.accounts ?? []).filter(
    (account) => account.kind === kind
  );
  const base = {
    accounts: accounts.map(({ available, label, resetsAt, usedPercent }) => ({
      available,
      label,
      ...present({ resetsAt, usedPercent }),
    })),
    kind,
    paceHours,
    samples: recent.length,
  };
  const left = accounts.reduce((sum, account) => sum + leftOf(account), 0);
  if (accounts.length === 0) {
    return {
      ...base,
      leftPercent: 0,
      reason: "no accounts of this kind",
      status: "unknown",
    };
  }
  const pace = paceOf(recent, kind);
  if (pace === undefined) {
    return {
      ...base,
      leftPercent: left,
      reason: "not enough samples yet",
      status: "unknown",
    };
  }
  const withPace = {
    ...base,
    leftPercent: left,
    pacePercentPerHour: Math.round(pace * 10) / 10,
  };
  if (pace <= 0) {
    return { ...withPace, reason: "no use in the last hours", status: "lasts" };
  }
  // Each window that resets later gives back what is used of it now.
  const resets = accounts
    .flatMap((account) => {
      const at =
        account.resetsAt === undefined
          ? Number.NaN
          : Date.parse(account.resetsAt);
      return Number.isFinite(at) && at > now
        ? [{ at, back: Math.min(100, account.usedPercent ?? 100) }]
        : [];
    })
    .toSorted((a, b) => a.at - b.at);
  let pool = left;
  let at = now;
  for (const reset of resets) {
    const dry = at + (pool / pace) * HOUR_MS;
    if (dry <= reset.at) {
      return {
        ...withPace,
        backAt: iso(reset.at),
        dryAt: iso(dry),
        status: "runs-dry",
      };
    }
    const { at: resetAt, back } = reset;
    pool -= pace * ((resetAt - at) / HOUR_MS);
    pool += back;
    at = resetAt;
  }
  const dry = at + (pool / pace) * HOUR_MS;
  if (dry - now > HORIZON_MS) {
    return {
      ...withPace,
      reason: "more than 14 days at this pace",
      status: "lasts",
    };
  }
  return { ...withPace, dryAt: iso(dry), status: "runs-dry" };
};
