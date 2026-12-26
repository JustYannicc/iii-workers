// What finished turns still take from each limit.
//
// A paid limit has one sum per billing period. A subscription limit has up to
// MOST entries, oldest first, because a provider reading covers only the turns
// that finished before it. Each entry holds the running total up to its
// `settledAt`, never its own share. Earlier releases keep the last entry of a
// bucket when they settle, and that one is then the whole amount at the latest
// time: they count too much until the next reading, never too little.
import { expires } from "./budgets.ts";
import type { Hold, State } from "./store.ts";
import type { Outcome } from "./types.ts";

type Settled = State["settled"][number];
type Debit = Hold["estimates"][number];

const MOST = 8;

const chargeKey = ({
  provider,
  bucket,
  unit,
  metered,
  resetAt,
}: Pick<Settled, "provider" | "bucket" | "unit" | "metered" | "resetAt">) =>
  JSON.stringify([provider, bucket, unit, metered, metered ? resetAt : null]);

/** Every entry with its own share instead of the running total. */
export const shares = (settled: State["settled"]): State["settled"] => {
  const before = new Map<string, number>();
  return settled.map((entry) => {
    if (entry.metered) {
      return entry;
    }
    const key = chargeKey(entry);
    const amount = Math.max(0, entry.amount - (before.get(key) ?? 0));
    before.set(key, entry.amount);
    return { ...entry, amount };
  });
};

/** One bucket's entries without the turns that finished before `at`. */
const since = (entries: readonly Settled[], at: number) => {
  const gone = entries.findLast((entry) => entry.settledAt < at)?.amount ?? 0;
  return entries.flatMap((entry) =>
    entry.settledAt < at ? [] : [{ ...entry, amount: entry.amount - gone }]
  );
};

/** Drops what can no longer count: a paid period that ended, and turns older
 * than any reading that may still admit one. */
export const unexpired = (
  settled: State["settled"],
  now: number,
  maxAgeMs: number
): State["settled"] =>
  [...Map.groupBy(settled, chargeKey).values()].flatMap((entries) =>
    entries[0]?.metered === true
      ? entries.filter((entry) => entry.resetAt > now)
      : since(entries, now - maxAgeMs)
  );

// Leaving an entry out moves its turns to the next one, so they count until a
// reading after that. Of nine entries the smallest pair holds at most a quarter.
// Never join across the newest known reading: turns from before it could then
// move past one reading after another.
const bounded = (entries: readonly Settled[], known: number) => {
  if (entries.length <= MOST) {
    return entries;
  }
  const older = entries.filter((entry) => entry.observedAt < known).length;
  const pairs = entries
    .slice(1)
    .flatMap((next, index) =>
      index === older - 1
        ? []
        : [{ index, amount: next.amount - (entries[index - 1]?.amount ?? 0) }]
    );
  const least = Math.min(...pairs.map(({ amount }) => amount));
  const joined = pairs.find(({ amount }) => amount === least)?.index;
  return entries.filter((_, index) => index !== joined);
};

/** The newest reading any turn on this limit was admitted with. An older one
 * can't admit another, so what this one covers is done with. */
const newestReading = (
  active: State["active"],
  provider: string,
  { bucket, observedAt }: Debit,
  entries: readonly Settled[]
) =>
  Math.max(
    observedAt,
    ...entries.map((entry) => entry.observedAt),
    ...active
      .filter((hold) => hold.provider === provider)
      .flatMap((hold) => hold.estimates)
      .filter((held) => !held.metered && held.bucket === bucket)
      .map((held) => held.observedAt)
  );

const added = (entries: readonly Settled[], charge: Settled): Settled => {
  const old = entries.at(-1);
  return {
    ...charge,
    resetAt: Math.max(charge.resetAt, old?.resetAt ?? 0),
    observedAt: Math.max(charge.observedAt, old?.observedAt ?? 0),
    amount: Math.min(
      Number.MAX_SAFE_INTEGER,
      (old?.amount ?? 0) + charge.amount
    ),
  };
};

/** Books what these turns took, as finished `now`. */
export const settle = (
  { settled, active }: Pick<State, "settled" | "active">,
  holds: readonly Hold[],
  now: number,
  outcome: Outcome
): State["settled"] => {
  const buckets = new Map<string, readonly Settled[]>(
    Map.groupBy(settled, chargeKey)
  );
  for (const { provider, estimates } of holds) {
    for (const estimate of estimates) {
      const { amount, unit, metered } = estimate;
      const actual =
        outcome.kind === "completed" ? outcome.actual?.[unit] : undefined;
      const charge: Settled = {
        ...estimate,
        provider,
        resetAt: expires(estimate, now),
        settledAt: now,
        amount:
          actual !== undefined && Number.isSafeInteger(actual) && actual >= 0
            ? actual
            : amount,
      };
      const key = chargeKey(charge);
      const entries = buckets.get(key) ?? [];
      if (metered) {
        buckets.set(key, [added(entries, charge)]);
        continue;
      }
      const known = newestReading(active, provider, estimate, entries);
      const open = since(entries, known);
      buckets.set(
        key,
        bounded(
          [
            // A clock set back must not keep an entry in the future.
            ...open.filter((entry) => entry.settledAt < now),
            added(open, { ...charge, observedAt: known }),
          ],
          known
        )
      );
    }
  }
  return [...buckets.values()].flat();
};
