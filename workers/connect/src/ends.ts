// When a sign-in or a key stops for good, so the person hears of it in time: the one rule for
// every service. What connect renews itself has no end here. An end comes from what the service
// said when it gave the sign-in (how long its refresh token lives), from the service's
// description (`lasts`), or, for an account its own worker signs in, from that worker's report.
import { Struct } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { projectOf } from "./api-off.ts";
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
  readonly for_good?: NonNullable<(typeof Ends.Type)["for_good"]>;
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

/** Why a refresh token's end can be done away with, where its service gives that life for one cause alone. */
const forGood = (
  members: readonly Pick<Service, "ends_early">[],
  life: number,
  clientId: string | undefined
): Pick<End, "for_good"> => {
  const early = members.find(
    ({ ends_early: each }) =>
      each !== undefined && life <= each.days * DAY + HOUR
  )?.ends_early;
  if (early === undefined) {
    return {};
  }
  const { at, because, fix } = early;
  const project = projectOf(clientId);
  return {
    for_good: {
      // Without the number the page still asks which project.
      at:
        project === undefined
          ? at.replace(/\?.*$/u, "")
          : at.replaceAll("{project}", project),
      because,
      fix,
    },
  };
};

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

/**
 * The end an account stopped at, where its person can keep the next sign-in from it. One that
 * stopped before that day stopped for another reason, which its status says.
 */
const endedEarly = (
  members: readonly Pick<Service, "ends_early">[],
  began: number,
  at: number,
  now: number,
  clientId: string | undefined
): typeof Ends.Type | undefined => {
  const cause = forGood(members, at - began, clientId);
  return cause.for_good === undefined || at > now
    ? undefined
    : { ...cause, at: new Date(at).toISOString(), latest: false, soon: true };
};

/** When a connected account's sign-in ends, of all that is known the earliest still to come. */
export const accountEnds = (
  record: Pick<
    AccountRecord,
    | "began_at"
    | "client_id"
    | "connected_at"
    | "expires_at"
    | "key_ends_at"
    | "refresh_ends_at"
    | "renewal_refused_at"
    | "status"
    | "web_session_at"
  >,
  /** The services the account has on. */
  members: readonly Pick<Service, "ends_early" | "lasts">[],
  now: number
): typeof Ends.Type | undefined => {
  const began = Date.parse(record.began_at ?? record.connected_at);
  const refresh = record.refresh_ends_at;
  if (record.status !== "connected") {
    return refresh === undefined
      ? undefined
      : endedEarly(members, began, Date.parse(refresh), now, record.client_id);
  }
  const said = [
    record.key_ends_at,
    record.renewal_refused_at === undefined ? undefined : record.expires_at,
    refresh,
  ].flatMap((at): readonly End[] => {
    if (at === undefined) {
      return [];
    }
    const end = { at: Date.parse(at), latest: false };
    return [
      at === refresh
        ? { ...end, ...forGood(members, end.at - began, record.client_id) }
        : end,
    ];
  });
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
