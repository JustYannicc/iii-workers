// When a sign-in or a key stops for good, so the person hears of it in time: the one rule for
// every service. What connect renews itself has no end here. An end comes from what the service
// said when it gave the sign-in (how long its refresh token lives), from the service's
// description (`lasts`), or, for an account its own worker signs in, from that worker's report.
import { Struct } from "effect";

import type { AccountRecord } from "./accounts.ts";
import type { Ends, Service } from "./contracts.ts";
import type { StepAccount } from "./steps-records.ts";

const DAY = 86_400_000;
/** The longest anyone is told ahead. */
const MOST_AHEAD = 14 * DAY;

interface End {
  readonly at: number;
  /** Only the longest it can last is known: it may stop before. */
  readonly latest: boolean;
  /** The service ends all of its kind that day, so renewing before does not move it. */
  readonly final?: true;
  readonly instead?: string;
}

/**
 * How `end` is shown now, for a sign-in that began at `began`. Soon is the last fourteen days, or
 * the last quarter of one that lasts less than eight weeks. One whose end has passed while the
 * account still works shows none: it was wrong.
 */
export const endShown = (
  end: End,
  began: number,
  now: number,
  /** It is soon this long before at least, however short the sign-in is. */
  least = 0
): typeof Ends.Type | undefined => {
  if (end.at <= now) {
    return undefined;
  }
  // A day that ends them all is said once, not anew for every one given shortly before it.
  const ahead =
    end.final === true
      ? MOST_AHEAD
      : Math.min(MOST_AHEAD, Math.max(least, (end.at - began) / 4));
  const { at, ...rest } = end;
  return {
    ...rest,
    at: new Date(at).toISOString(),
    soon: now >= at - ahead,
  };
};

const endsOf = (
  { lasts }: Pick<Service, "lasts">,
  began: number
): readonly End[] => {
  if (lasts === undefined) {
    return [];
  }
  const latest = lasts.at_most === true;
  const ends: End[] = [];
  if (lasts.days !== undefined) {
    ends.push({ at: began + lasts.days * DAY, latest });
  }
  if (lasts.until !== undefined) {
    const last = { at: Date.parse(lasts.until), final: true, latest } as const;
    ends.push(
      lasts.instead === undefined ? last : { ...last, instead: lasts.instead }
    );
  }
  return ends;
};

const HOUR = 3_600_000;

/**
 * What a renewal makes of a refresh token's end. A service that gives each new one a whole life
 * again (its end moved) has none while connect renews it. One that counts down to the same day
 * keeps it, and so does a token the renewal kept without a word of its life; a new token of which
 * nothing is said has no known end.
 */
export const refreshEnd = (
  before: Pick<AccountRecord, "refresh_ends_at" | "refresh_rolls">,
  /** Epoch ms, when the renewal's answer said it. */
  said: number | undefined,
  /** The renewal kept the refresh token. */
  kept: boolean
): Pick<AccountRecord, "refresh_ends_at" | "refresh_rolls"> => {
  if (said === undefined) {
    return kept
      ? Struct.pick(before, ["refresh_ends_at", "refresh_rolls"])
      : {};
  }
  const first =
    before.refresh_ends_at === undefined
      ? said
      : Date.parse(before.refresh_ends_at);
  // The first end is what the next renewal is held against, so one that moves by minutes each
  // time adds up to one that moved.
  return before.refresh_rolls === true || said - first > HOUR
    ? { refresh_rolls: true }
    : { refresh_ends_at: new Date(Math.min(said, first)).toISOString() };
};

/** When a connected account's sign-in ends, of all that is known the earliest still to come. */
export const accountEnds = (
  record: Pick<
    AccountRecord,
    | "began_at"
    | "connected_at"
    | "expires_at"
    | "key_ends_at"
    | "refresh_ends_at"
    | "renewal_refused_at"
    | "status"
    | "web_session_at"
  >,
  /** The services the account has on. */
  members: readonly Pick<Service, "lasts">[],
  now: number
): typeof Ends.Type | undefined => {
  if (record.status !== "connected") {
    return undefined;
  }
  const began = Date.parse(record.began_at ?? record.connected_at);
  const said = [
    record.key_ends_at,
    record.refresh_ends_at,
    record.renewal_refused_at === undefined ? undefined : record.expires_at,
  ].flatMap((at) =>
    at === undefined ? [] : [{ at: Date.parse(at), latest: false }]
  );
  const [first] = [...said, ...members.flatMap((each) => endsOf(each, began))]
    .filter(({ at }) => at > now)
    .toSorted((one, other) => one.at - other.at);
  // A website sign-in says an end only when nothing renews it, often hours after it began.
  const least = record.web_session_at === undefined ? 0 : DAY;
  return first === undefined ? undefined : endShown(first, began, now, least);
};

/** The same for an account its own worker signs in, which opening the app keeps. */
export const stepEnds = (
  record: Pick<StepAccount, "connected_at" | "ends_at" | "status">,
  now: number
): typeof Ends.Type | undefined => {
  if (record.ends_at === undefined || record.status !== "connected") {
    return undefined;
  }
  const at = Date.parse(record.ends_at);
  // Its worker speaks up only when it is time.
  return Number.isNaN(at) || at <= now
    ? undefined
    : {
        at: new Date(at).toISOString(),
        latest: false,
        open_app: true,
        soon: true,
      };
};

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
});

/** 23 March. */
export const dayNamed = (at: string) => DATE.format(new Date(at));
