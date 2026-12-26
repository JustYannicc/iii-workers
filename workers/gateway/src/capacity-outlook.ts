import type { NoOutlook } from "./capacity-contract.ts";
// Whether a kind of account runs out within three days, and between when and when. One pace is a
// poor guess of the days to come: a burst or a quiet night bends it. So the longest limit is played
// forward by three of them, and only where all agree is it said that the accounts run out. Pure.
import { isSameReset, quotaRunway } from "./capacity-quota.ts";
import type { KnownUse } from "./capacity-quota.ts";
import { pointOf } from "./capacity-trail.ts";
import type { TrailPoint } from "./capacity-trail.ts";
import type { CapacitySample } from "./capacity.ts";
import { present } from "./fields.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const PACES = [3, 24, 168] as const;
/** How far ahead anything is said. */
const AHEAD_MS = 72 * HOUR_MS;
/** Two readings further apart than this say nothing of the time between: the gateway was away. */
const GAP_MS = 2.5 * HOUR_MS;
const STEP_MS = 10 * MINUTE_MS;

/** An outlook, or why there is none; neither where none is needed. */
export interface Ahead {
  readonly noOutlook?: typeof NoOutlook.Type;
  readonly outlook?: Outlook;
}
export interface Outlook {
  readonly backAt?: string;
  readonly from?: string;
  readonly minutes?: number;
  readonly paces: readonly number[];
  readonly status: "lasts" | "may-run-out" | "runs-out";
  readonly to?: string;
  /** Accounts nobody has read lately: they count as whole. */
  readonly unread: number;
  /** Until when it can be believed without another reading. */
  readonly validUntil: string;
}

const iso = (at: number) =>
  new Date(Math.round(at / MINUTE_MS) * MINUTE_MS).toISOString();

/** The one length all accounts' limits have. */
const sameLength = (lengths: readonly (number | undefined)[]) =>
  new Set(lengths).size === 1 ? lengths[0] : undefined;

/**
 * How many points of one account's limit are used in an hour, over the last `hours`; none where less
 * than half of them was read. It is the use of everybody who was read, also of an account that is
 * gone since: the others have to carry it now. Only the time between two readings of an account
 * counts, so neither a gap nor a new account makes the use look slower or faster than it was.
 */
const paceOver = (
  points: readonly TrailPoint[],
  hours: number,
  now: number
): number | undefined => {
  const last = new Map<
    string,
    TrailPoint["accounts"][number] & { readonly at: number }
  >();
  let covered = 0;
  let coveredTo = now - hours * HOUR_MS;
  let grown = 0;
  for (const { accounts, at, out = [] } of points) {
    if (at < now - hours * HOUR_MS || at > now) {
      continue;
    }
    // What was used while it was left out is counted with the one read instead, or is not ours.
    for (const index of out) {
      last.delete(index);
    }
    for (const account of accounts) {
      const before = last.get(account.index);
      last.set(account.index, { ...account, at });
      if (before === undefined || at - before.at > GAP_MS) {
        continue;
      }
      covered += Math.max(0, at - Math.max(coveredTo, before.at));
      coveredTo = Math.max(coveredTo, at);
      if (
        before.resetsAt === account.resetsAt ||
        isSameReset(before.resetsAt, account.resetsAt)
      ) {
        grown += Math.max(0, account.used - before.used);
      }
    }
  }
  return covered >= (hours / 2) * HOUR_MS
    ? grown / (covered / HOUR_MS)
    : undefined;
};

/** When an account's limit renews, as often as it does until `until`. */
const renewals = (
  { minutes, renewsAfter, resetsAt }: KnownUse,
  now: number,
  until: number
) => {
  const times: number[] = [];
  const every = (minutes ?? renewsAfter ?? 0) * MINUTE_MS;
  // One that nobody used since it renewed begins with the next use.
  const unused = renewsAfter === undefined ? Number.NaN : now + every;
  const first = resetsAt === undefined ? unused : Date.parse(resetsAt);
  for (let at = first; at > now && at <= until; at += every) {
    times.push(at);
    if (every <= 0) {
      break;
    }
  }
  return times;
};

/**
 * When nothing is left of the accounts at this pace, within the time anything is said of. The use is
 * spread over those that have something left, and each gives back all that is used of it by the time
 * it renews.
 */
const dryAt = (
  accounts: readonly KnownUse[],
  pace: number,
  now: number
): number | undefined => {
  const left = accounts.map(({ used = 0 }) => Math.max(0, 100 - used));
  const events = accounts
    .flatMap((account, index) =>
      renewals(account, now, now + AHEAD_MS).map((at) => ({ at, index }))
    )
    .toSorted((a, b) => a.at - b.at);
  for (let at = now; at < now + AHEAD_MS; at += STEP_MS) {
    while (events[0] !== undefined && events[0].at <= at) {
      const renewed = events.shift();
      if (renewed !== undefined) {
        left[renewed.index] = 100;
      }
    }
    const pool = left.reduce((sum, each) => sum + each, 0);
    const use = (pace * STEP_MS) / HOUR_MS;
    if (pool <= use) {
      const dry = pool === 0 ? at : at + (pool / pace) * HOUR_MS;
      // One that renews first goes on from there.
      if (events[0] === undefined || events[0].at > dry) {
        return dry;
      }
    }
    const share = pool === 0 ? 0 : Math.max(0, 1 - use / pool);
    for (const [index, each] of left.entries()) {
      left[index] = each * share;
    }
  }
  return undefined;
};

/**
 * The outlook of the longest limit, or why there is none: once the last reading is older than
 * `freshMs`, and while too little was read. To say that it lasts takes two paces, as it does to say
 * that it runs out. Neither while nobody is usable or nothing is left, which needs no forecast.
 */
export const outlookOf = ({
  freshMs,
  kind,
  now,
  samples,
  trail,
}: {
  readonly freshMs: number;
  readonly kind: string;
  readonly now: number;
  readonly samples: readonly CapacitySample[];
  readonly trail: readonly TrailPoint[];
}): Ahead => {
  const first = samples.at(0);
  const latest = samples.at(-1);
  if (first === undefined || latest === undefined) {
    return { noOutlook: "too-little-read" };
  }
  if (now - latest.at > freshMs) {
    return { noOutlook: "not-read-lately" };
  }
  // What the accounts have now is only ever what the last hours say; the trail is for the pace.
  const known = quotaRunway(samples, kind, "long", now, 1)?.known ?? [];
  const read = known.filter(({ used }) => used !== undefined);
  if (known.every(({ used = 0 }) => used >= 100)) {
    return {};
  }
  if (read.length === 0) {
    return { noOutlook: "accounts-unread" };
  }
  const points = [
    ...trail.filter(({ at }) => at < first.at),
    ...samples.map(pointOf),
  ].map((point) => ({
    ...point,
    accounts: point.accounts.filter((account) => account.kind === kind),
  }));
  const paces = PACES.flatMap((hours) => {
    const pace = paceOver(points, hours, now);
    return pace === undefined ? [] : [{ hours, pace }];
  });
  const ends = (accounts: readonly KnownUse[]) =>
    paces.flatMap(({ pace }) => dryAt(accounts, pace, now) ?? []);
  const dry = ends(known).toSorted((a, b) => a - b);
  const [earliest] = dry;
  const latestDry = dry.at(-1);
  const unread = known.length - read.length;
  const said = {
    paces: paces.map(({ hours }) => hours),
    unread,
    validUntil: iso(latest.at + freshMs),
    ...present({
      minutes: sameLength(
        known.map(({ minutes, renewsAfter }) => minutes ?? renewsAfter)
      ),
    }),
  };
  if (earliest === undefined || latestDry === undefined) {
    if (paces.length < 2) {
      return { noOutlook: "too-little-read" };
    }
    // Lasting only because of accounts nobody has read is not known.
    return unread === 0 || ends(read).length === 0
      ? { outlook: { ...said, status: "lasts" } }
      : { noOutlook: "accounts-unread" };
  }
  if (dry.length < paces.length || paces.length < 2) {
    return {
      outlook: { ...said, from: iso(earliest), status: "may-run-out" },
    };
  }
  const back = known
    .flatMap((account) => renewals(account, now, now + 2 * 168 * HOUR_MS))
    .filter((at) => at > latestDry);
  return {
    outlook: {
      ...said,
      from: iso(earliest),
      status: "runs-out",
      to: iso(latestDry),
      ...(back.length > 0 && { backAt: iso(Math.min(...back)) }),
    },
  };
};
