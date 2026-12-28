import { patternOf } from "./capture-format.ts";
import { outForPaidUsage } from "./readings.ts";
import type { Reading, RouteReading } from "./readings.ts";
import { contradictory } from "./subscription-cycle.ts";

type Slot = Pick<
  RouteReading,
  "account" | "hold" | "provider" | "unavailable" | "unavailableReason"
> & { readonly windows: readonly unknown[] };

/** An account without a usable reading, in all its models. A disconnected or
 * held account is none of these: somebody has to act on it. One that is out
 * because of paid use gives no balance either, and planning goes on without it. */
export const isUnread = (models: readonly Slot[]) =>
  models.every(
    (r) =>
      (r.unavailable === true || outForPaidUsage(r)) && r.windows.length === 0
  );

/** An account that somebody has to sign in, or give back to the pool. */
export const isDisconnected = (
  models: readonly (Slot & Pick<RouteReading, "billing" | "connected">)[]
) =>
  models.every(
    (r) =>
      r.billing === "quota" &&
      !r.connected &&
      r.unavailable !== true &&
      !outForPaidUsage(r)
  );

const unread = (slots: readonly Slot[], provider: string) => {
  const own = slots.filter((r) => r.provider === provider);
  return new Set(
    [...Map.groupBy(own, (r) => r.account)].flatMap(([account, models]) =>
      isUnread(models) ? [account] : []
    )
  );
};

// A month of minutes repeats a few layouts, and they already say it.
const known = new WeakMap<object, Map<string, ReadonlySet<string>>>();

/** The accounts of a provider that one minute could not read. */
export const unreadAccounts = (
  row: Reading,
  provider: string
): ReadonlySet<string> => {
  const pattern = patternOf(row);
  if (!pattern) {
    return unread(row.routes, provider);
  }
  const byProvider =
    known.get(pattern) ?? new Map<string, ReadonlySet<string>>();
  known.set(pattern, byProvider);
  const accounts =
    byProvider.get(provider) ??
    unread(
      pattern.entries.map(({ s }) => s),
      provider
    );
  byProvider.set(provider, accounts);
  return accounts;
};

/** The accounts with a limit in use that has no reset time. */
export const undatedAccounts = (
  row: Reading,
  provider: string
): ReadonlySet<string> =>
  new Set(
    row.routes.flatMap((r) =>
      r.provider === provider && r.windows.some((w) => contradictory(r, w))
        ? [r.account]
        : []
    )
  );
