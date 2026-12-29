// When the gateway may use a saved Claude reset by itself: only for an account whose week is used up and
// far from renewing, one a day, and not while another account has room. Pure.
import type { Grant, Limits } from "./resets-ask.ts";
import { endOf, soonestFirst } from "./resets-order.ts";

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const USED_UP = 99;
/** An account under this has room, so nothing has to be used up for another. */
const ROOM_BELOW = 97;
/** A week that renews sooner by itself is waited for. */
const WORTH_MS = 12 * HOUR_MS;
/** A reset that ends this soon is lost if it is not used, whatever the others have. */
const ENDS_SOON_MS = DAY_MS;

/** One Claude account as Claude itself describes it now. */
export interface Asked {
  /** A reset was sent for it and may still be on its way: it may have room in a moment. */
  readonly busy: boolean;
  readonly grants: readonly Grant[];
  /** Its one of the day was used, or an earlier use of it is still open. */
  readonly spent: boolean;
  /** Undefined: Claude did not say. */
  readonly windows: Limits["windows"] | undefined;
}

/** Claude's limit of the week over all models; those of one model say nothing of the account. */
const weekOf = ({ windows }: Asked) =>
  windows?.find(({ name }) => name === "7d");

/** An account of which nothing is known counts as having room: a used reset is gone. */
const hasRoom = (account: Asked) =>
  (weekOf(account)?.usedPercent ?? 0) < ROOM_BELOW;

const isUsedUp = (account: Asked) =>
  (weekOf(account)?.usedPercent ?? 0) >= USED_UP;

const renewsAt = (account: Asked) => {
  const renews = weekOf(account)?.resetsAt;
  return renews === undefined ? -Infinity : Date.parse(renews);
};

/** Only one that Claude says refills the week, and that can be used now. */
const fits = ({ blocked, refills }: Grant) =>
  blocked === undefined && (refills === "week" || refills === "both");

export type WhyNothing =
  | "one_on_its_way"
  | "no_reset"
  | "none_used_up"
  | "others_have_room"
  | "renews_soon"
  | "used_today";

/**
 * The one reset to use now, or why none: of an account the one that ends first, and of several accounts
 * the one that gains most, whose own week renews last. One that would be lost within a day goes before.
 */
export const resetToUse = <Account extends Asked>(
  accounts: readonly Account[],
  now: number
):
  | { readonly account: Account; readonly grant: Grant }
  | { readonly nothing: WhyNothing } => {
  if (accounts.some(({ busy }) => busy)) {
    return { nothing: "one_on_its_way" };
  }
  const empty = accounts.filter(isUsedUp);
  if (empty.length === 0) {
    return { nothing: "none_used_up" };
  }
  const late = empty.filter((account) => renewsAt(account) - now > WORTH_MS);
  if (late.length === 0) {
    return { nothing: "renews_soon" };
  }
  const open = late.filter(({ spent }) => !spent);
  if (open.length === 0) {
    return { nothing: "used_today" };
  }
  const offers = open
    .flatMap((account) => {
      const [grant] = soonestFirst(account.grants.filter(fits));
      return grant === undefined
        ? []
        : [{ account, endsSoon: endOf(grant) - now <= ENDS_SOON_MS, grant }];
    })
    .toSorted(
      (a, b) =>
        Number(b.endsSoon) - Number(a.endsSoon) ||
        renewsAt(b.account) - renewsAt(a.account)
    );
  const [first] = offers;
  if (first === undefined) {
    return { nothing: "no_reset" };
  }
  return accounts.some(hasRoom) && !first.endsSoon
    ? { nothing: "others_have_room" }
    : { account: first.account, grant: first.grant };
};
