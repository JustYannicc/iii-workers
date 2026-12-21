// Service account limits are separate for reads and writes, but shared for the daily quota.
// SDK 0.5 supplies no structured reset time. Keep only the duration from the documented replies.
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETRY =
  /\bretry in (?:(?<hours>\d+) hours?(?: and )?)?(?:(?<minutes>\d+) minutes?(?: and )?)?(?:(?<seconds>\d+) seconds?)?(?= or |[.,]|$)/iu;
const DAILY = /this 1password account is allowed to make/iu;

const suggestedWait = (message: string) => {
  const parts = RETRY.exec(message)?.groups;
  const ms =
    Number(parts?.hours ?? 0) * HOUR +
    Number(parts?.minutes ?? 0) * MINUTE +
    Number(parts?.seconds ?? 0) * SECOND;
  return Math.min(ms, DAY);
};

export type Operation = "read" | "write";
type Scope = Operation | "all";

interface Limit {
  readonly at: number;
  readonly until: number;
  readonly backoff: number;
  probing: boolean;
}

export const cooldowns = (now: () => number) => {
  const limits: Record<Scope, Limit | undefined> = {
    all: undefined,
    read: undefined,
    write: undefined,
  };
  const blocked = (limit: Limit | undefined) =>
    limit !== undefined && (limit.probing || now() < limit.until);

  const status = (operation: Operation) => {
    const limit = blocked(limits.all)
      ? limits.all
      : (limits[operation] ?? limits.all);
    return limit && { at: limit.at, blocked: blocked(limit) };
  };

  const begin = (operation: Operation) => {
    if (status(operation)?.blocked === true) {
      return;
    }
    // Only the first caller after expiry may try. Older requests still in flight cannot
    // clear a newer refusal, or multiply the backoff for a single burst.
    const previous = { ...limits };
    for (const limit of [previous.all, previous[operation]]) {
      if (limit) {
        limit.probing = true;
      }
    }
    return (
      refusal?:
        | "inconclusive"
        | {
            readonly message: string;
            readonly signingIn: boolean;
          }
    ) => {
      // A timeout says nothing about the quota. Keep the elapsed limit and
      // allow one new probe immediately, without starting a wait for a network error.
      if (refusal === "inconclusive") {
        for (const limit of [previous.all, previous[operation]]) {
          if (limit) {
            limit.probing = false;
          }
        }
        return;
      }
      const scope =
        refusal && (refusal.signingIn || DAILY.test(refusal.message))
          ? "all"
          : operation;
      const prior = previous[scope];
      const current = limits[scope];
      for (const key of ["all", operation] as const) {
        if (limits[key] === previous[key]) {
          limits[key] = undefined;
        }
      }
      if (refusal) {
        const backoff = Math.min((prior?.backoff ?? MINUTE / 2) * 2, HOUR);
        const delay = Math.max(
          30 * SECOND,
          suggestedWait(refusal.message) || backoff
        );
        limits[scope] = {
          at: Date.now(),
          backoff: Math.max(current?.backoff ?? 0, backoff),
          probing: false,
          until: Math.max(current?.until ?? 0, now() + delay),
        };
      }
    };
  };
  return { begin, status };
};
