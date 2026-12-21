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
}

export const cooldowns = (now: () => number) => {
  const limits: Record<Scope, Limit | undefined> = {
    all: undefined,
    read: undefined,
    write: undefined,
  };
  const blocked = (limit: Limit | undefined) =>
    limit !== undefined && now() < limit.until;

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
    // Give a recovery request one minute of exclusive access. A stuck SDK
    // promise still holds its concurrency permit, but another free slot can probe.
    const keys = ["all", operation] as const;
    const previous = { ...limits };
    const deadline = now() + MINUTE;
    for (const key of keys) {
      const limit = previous[key];
      if (limit) {
        limits[key] = { ...limit, until: deadline };
      }
    }
    const claimed = { ...limits };
    const recovering = keys.some((key) => previous[key] !== undefined);
    const current = () =>
      (!recovering || now() < deadline) &&
      keys.every((key) => limits[key] === claimed[key]);
    const finish = (
      refusal?:
        | "inconclusive"
        | {
            readonly message: string;
            readonly signingIn: boolean;
          }
    ) => {
      // Only the owner can end a probe. An inconclusive reply restores the
      // elapsed deadline so the next caller can try with the same backoff.
      for (const key of keys) {
        if (limits[key] === claimed[key]) {
          const prior = previous[key];
          limits[key] =
            refusal === "inconclusive" && prior ? { ...prior } : undefined;
        }
      }
      if (refusal !== undefined && refusal !== "inconclusive") {
        const scope =
          refusal.signingIn || DAILY.test(refusal.message) ? "all" : operation;
        const prior = previous[scope];
        const newer = limits[scope];
        const backoff = Math.min((prior?.backoff ?? MINUTE / 2) * 2, HOUR);
        const delay = Math.max(
          30 * SECOND,
          suggestedWait(refusal.message) || backoff
        );
        limits[scope] = {
          at: Date.now(),
          backoff: Math.max(newer?.backoff ?? 0, backoff),
          until: Math.max(newer?.until ?? 0, now() + delay),
        };
      }
    };
    return { current, deadline, finish, recovering };
  };
  return { begin, status };
};
