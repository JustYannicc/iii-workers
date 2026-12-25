// What is left of a kind of account, for the notice before it runs out (capacity-notice.ts). It
// asks another question than gateway::capacity::runway, which says when no account can serve: here
// each limit is taken by itself, the longest one of every account and the five hours below it, and
// both are played forward by the same runwayOf. Pure.
import { minutesOf, ownWindows, ruleWindow } from "./balance-rule.ts";
import type { CapacitySample, Runway, SampledAccount } from "./capacity.ts";
import { runwayOf } from "./capacity.ts";
import type { Account } from "./contracts.ts";
import { present } from "./fields.ts";
import { QUOTA_REASONS } from "./limits-recovery.ts";
import { isSpent } from "./limits-windows.ts";

type AccountReading = typeof Account.Type;
type Quota = NonNullable<SampledAccount["quota"]>;
type Window = NonNullable<Quota["long"]>;
type VendorWindow = AccountReading["limits"]["windows"][number];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const SESSION_MINUTES = 300;
/** Resets that differ by less are one: some services answer with the seconds that are left. */
const SAME_RESET_MS = 5 * MINUTE_MS;
/**
 * The longest the proxy pauses an account by itself, after a refusal without a time
 * (CLIProxyAPI's quotaBackoffMax): no limit need be spent then.
 */
const LONGEST_PAUSE_MS = 30 * MINUTE_MS;

export type Limit = "long" | "session";

/** When nothing is left of a limit, and whether that is so already. */
export interface Dry {
  readonly at: number;
  readonly usedUp: boolean;
}

const usedOf = (window: VendorWindow) => {
  if (isSpent(window)) {
    return 100;
  }
  return (
    window.usedPercent ??
    (window.leftPercent === undefined ? undefined : 100 - window.leftPercent)
  );
};

const windowOf = (window: VendorWindow | undefined): Window | undefined => {
  const usedPercent = window === undefined ? undefined : usedOf(window);
  return window === undefined || usedPercent === undefined
    ? undefined
    : {
        usedPercent,
        ...present({ minutes: minutesOf(window), resetsAt: window.resetsAt }),
      };
};

/** Until when a limit of the whole account holds it back, as the proxy was told by the vendor. */
const heldUntil = ({ available, cooldowns }: AccountReading) => {
  const times = available
    ? []
    : cooldowns.flatMap(({ reason, retryAt, scope }) =>
        scope === "credential" && QUOTA_REASONS.has(reason)
          ? [Date.parse(retryAt)]
          : []
      );
  return times.length === 0 ? undefined : Math.max(...times);
};

export const isSameReset = (
  one: string | undefined,
  other: string | undefined
) =>
  one !== undefined &&
  other !== undefined &&
  Math.abs(Date.parse(one) - Date.parse(other)) <= SAME_RESET_MS;

/**
 * The limit a hold belongs to: the one that renews when it ends, by this reading or the last one,
 * else by how long it still is. The last one also has what was said of the same hold before.
 */
const heldLimit = (
  quota: Quota,
  last: Quota,
  until: string,
  now: number
): Limit | undefined => {
  for (const { long, session } of [quota, last]) {
    if (isSameReset(session?.resetsAt, until)) {
      return "session";
    }
    if (isSameReset(long?.resetsAt, until)) {
      return "long";
    }
  }
  const { long, session } = { ...last, ...quota };
  const left = Date.parse(until) - now;
  if (left <= LONGEST_PAUSE_MS) {
    return undefined;
  }
  // Without a five-hour limit, or a longest one that ends at another time, nobody knows which it is.
  const hasSession = session !== undefined || long?.resetsAt !== undefined;
  return hasSession && left <= SESSION_MINUTES * MINUTE_MS + SAME_RESET_MS
    ? "session"
    : "long";
};

/**
 * An account's longest limit and the five hours below it, as last read. A refusal is newer than a
 * reading: an account held back has nothing left of the limit that ends when the hold does. `last` is
 * what was known of it before.
 */
export const quotaOf = (
  account: AccountReading,
  now: number,
  last: Quota = {}
): Quota => {
  const longest = ruleWindow(account, "long");
  const quota: Quota = present({
    long: windowOf(longest),
    session: windowOf(
      ownWindows(account).find(
        (window) => window !== longest && minutesOf(window) === SESSION_MINUTES
      )
    ),
  });
  const held = heldUntil(account);
  if (held === undefined || held <= now) {
    return quota;
  }
  const until = new Date(held).toISOString();
  const which = heldLimit(quota, last, until, now);
  if (which === undefined) {
    return quota;
  }
  const known = quota[which] ?? last[which];
  const resetsAt = isSameReset(known?.resetsAt, until)
    ? known?.resetsAt
    : until;
  return {
    ...quota,
    [which]: { ...known, ...present({ resetsAt }), usedPercent: 100 },
  };
};

/** What the proxy says of an account that only its person can bring back (CooldownView's reasons). */
const PERSON_REASONS = new Set([
  "invalid_grant",
  "payment_required",
  "unauthorized",
]);

/**
 * Whether nobody can use an account until its person acts: turned off, signed out or unpaid. The
 * proxy tries no more, or waits for one of those. A vendor's error that passes is neither, and the
 * account keeps the quota it has.
 */
export const needsPerson = ({
  available,
  cooldowns,
  enabled,
  nextRetryAt,
}: AccountReading) =>
  !enabled ||
  (!available &&
    ((cooldowns.length === 0 && nextRetryAt === undefined) ||
      cooldowns.some(({ reason }) => PERSON_REASONS.has(reason))));

/** A window that still runs, as it was read; none where it renewed since, or nobody read it. */
const running = (window: Window | undefined, now: number) =>
  window?.resetsAt !== undefined && Date.parse(window.resetsAt) <= now
    ? undefined
    : window;

/** The window that holds an account back under a limit, or none when it is whole or unread. */
const windowUnder = (
  { long, session }: Quota,
  limit: Limit,
  now: number
): Window | undefined => {
  const longNow = running(long, now);
  // Five hours are no use while the longer limit is spent.
  return limit === "long" || (longNow?.usedPercent ?? 0) >= 100
    ? longNow
    : running(session, now);
};

/** What is known of an account's use of a limit; no figure where nobody has read it. */
export interface KnownUse {
  readonly index: string;
  /** Held back by the longer limit, so that its five hours give nothing back when they renew. */
  readonly isHeld?: true;
  /** Read before the account was last left out: nobody knows yet whether it can be used again. */
  readonly isOld?: true;
  /** How long the limit is. */
  readonly minutes?: number;
  /** The same of a limit that renewed and was not used since: it begins with the next use. */
  readonly renewsAfter?: number;
  readonly resetsAt?: string;
  readonly used?: number;
}

/**
 * The limits of every account as last read. What a reading leaves out stands as an earlier one had
 * it: a proxy that starts again has read nobody.
 */
export const lastQuotas = (
  samples: readonly CapacitySample[]
): ReadonlyMap<string, Quota> => {
  const known = new Map<string, Quota>();
  for (const { accounts } of samples) {
    for (const { index, quota } of accounts) {
      known.set(index, { ...known.get(index), ...quota });
    }
  }
  return known;
};

const isSameWindow = (one: Window | undefined, other: Window | undefined) =>
  one?.usedPercent === other?.usedPercent && one?.resetsAt === other?.resetsAt;

/** The accounts of a kind that somebody can use, as last read. */
const usableNow = (samples: readonly CapacitySample[], kind: string) => {
  const known = lastQuotas(samples);
  return (samples.at(-1)?.accounts ?? []).flatMap((account) => {
    if (account.kind !== kind || account.out === true) {
      return [];
    }
    const { index } = account;
    const quota = known.get(index) ?? {};
    const wasOut = samples.findLastIndex(({ accounts }) =>
      accounts.some((each) => each.index === index && each.out === true)
    );
    const before = lastQuotas(samples.slice(0, wasOut + 1)).get(index);
    const isOld =
      before !== undefined &&
      isSameWindow(before.long, quota.long) &&
      isSameWindow(before.session, quota.session);
    return [{ ...account, isOld, quota }];
  });
};
type Usable = ReturnType<typeof usableNow>[number];

const knownUse = (
  { index, isOld, quota }: Usable,
  limit: Limit,
  now: number
): KnownUse => {
  const window = windowUnder(quota, limit, now);
  const isHeld =
    limit === "session" && window !== undefined && window === quota.long;
  const isRead = quota.long !== undefined || quota.session !== undefined;
  return {
    index,
    ...present({
      isHeld: isHeld ? (true as const) : undefined,
      isOld: isOld ? (true as const) : undefined,
      minutes: window?.minutes,
      renewsAfter: window === undefined ? quota[limit]?.minutes : undefined,
      resetsAt: window?.resetsAt,
      used: window?.usedPercent ?? (isRead ? 0 : undefined),
    }),
  };
};

/**
 * The readings of these accounts under one limit. Now, one that is whole or that nobody has read has
 * all of it. Before now only windows that ran at that time count, so that nothing but use looks like
 * use, and a reset said a little otherwise is the one said since.
 */
const readingsUnder = (
  samples: readonly CapacitySample[],
  usable: readonly Usable[],
  limit: Limit,
  now: number
): readonly CapacitySample[] => {
  const later = new Map<string, string | undefined>();
  const latest = usable.map((account) => {
    const { resetsAt, used = 0 } = knownUse(account, limit, now);
    later.set(account.index, resetsAt);
    const { index, kind, label } = account;
    return {
      available: true,
      index,
      kind,
      label,
      usedPercent: used,
      ...present({ resetsAt }),
    };
  });
  const earlier = samples
    .slice(0, -1)
    .toReversed()
    .flatMap(({ accounts, at }) => {
      const read = accounts.flatMap(({ index, kind, label, quota = {} }) => {
        const window = windowUnder(quota, limit, at);
        if (!later.has(index) || window === undefined) {
          return [];
        }
        const since = later.get(index);
        const resetsAt = isSameReset(window.resetsAt, since)
          ? since
          : window.resetsAt;
        later.set(index, resetsAt);
        return [
          {
            available: true,
            index,
            kind,
            label,
            usedPercent: window.usedPercent,
            ...present({ resetsAt }),
          },
        ];
      });
      // A sample that read nobody says nothing of the pace.
      return read.length === 0 ? [] : [{ accounts: read, at }];
    });
  return [
    ...earlier.toReversed(),
    { accounts: latest, at: samples.at(-1)?.at ?? now },
  ];
};

/**
 * What is left of one limit over the accounts of a kind that somebody can use, and when that is
 * gone at the pace of the last `paceHours`; with it, what is known of each account. None without an
 * account, and none of the five hours where one that was read has no such limit: that one goes on.
 */
export const quotaRunway = (
  samples: readonly CapacitySample[],
  kind: string,
  limit: Limit,
  now: number,
  paceHours: number
): { known: readonly KnownUse[]; runway: Runway } | undefined => {
  const usable = usableNow(samples, kind);
  const goesOn =
    limit === "session" &&
    usable.some(
      ({ quota }) =>
        quota.long !== undefined &&
        quota.session === undefined &&
        (running(quota.long, now)?.usedPercent ?? 0) < 100
    );
  return usable.length === 0 || goesOn
    ? undefined
    : {
        known: usable.map((account) => knownUse(account, limit, now)),
        runway: runwayOf(
          readingsUnder(samples, usable, limit, now),
          kind,
          now,
          paceHours
        ),
      };
};

/** Whether nothing is left of the limit in any account. */
export const isUsedUp = ({ accounts }: Runway) =>
  accounts.every(({ usedPercent = 0 }) => usedPercent >= 100);

/** When nothing is left, if that is within `hours`; now, where nothing is left already. */
export const dryWithin = (
  runway: Runway,
  hours: number,
  now: number
): Dry | undefined => {
  if (isUsedUp(runway)) {
    return { at: now, usedUp: true };
  }
  const at = runway.dryAt === undefined ? Number.NaN : Date.parse(runway.dryAt);
  return at - now <= hours * HOUR_MS ? { at, usedUp: false } : undefined;
};

/** When the first of the accounts renews: where nothing is left, when it goes on. */
export const firstReset = (runway: Runway, now: number) => {
  const times = runway.accounts.flatMap(({ resetsAt }) => {
    const time = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt);
    return time > now ? [time] : [];
  });
  return times.length === 0 ? undefined : Math.min(...times);
};
