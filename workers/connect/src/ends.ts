// When a sign-in or a key stops for good, so the person hears of it in time: the one rule for
// every service. What connect renews itself has no end here. An end comes from what the service
// said when it gave the sign-in (how long its refresh token lives), from the service's
// description (`lasts`), or, for an account its own worker signs in, from that worker's report.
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
}

/**
 * How `end` is shown now, for a sign-in that began at `began`. Soon is the last fourteen days, or
 * the last quarter of one that lasts less than eight weeks. One whose end has passed while the
 * account still works shows none: it was wrong.
 */
export const endShown = (
  end: End,
  began: number,
  now: number
): typeof Ends.Type | undefined => {
  if (end.at <= now) {
    return undefined;
  }
  const ahead = Math.min(MOST_AHEAD, Math.max(0, end.at - began) / 4);
  return {
    at: new Date(end.at).toISOString(),
    latest: end.latest,
    soon: now >= end.at - ahead,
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
  return [
    ...(lasts.days === undefined
      ? []
      : [{ at: began + lasts.days * DAY, latest }]),
    ...(lasts.until === undefined
      ? []
      : [{ at: Date.parse(lasts.until), latest }]),
  ];
};

/** When a connected account's sign-in ends, of all that is known the earliest still to come. */
export const accountEnds = (
  record: Pick<
    AccountRecord,
    "began_at" | "connected_at" | "refresh_ends_at" | "status"
  >,
  /** The services the account has on. */
  members: readonly Pick<Service, "lasts">[],
  now: number
): typeof Ends.Type | undefined => {
  if (record.status !== "connected") {
    return undefined;
  }
  const began = Date.parse(record.began_at ?? record.connected_at);
  const said =
    record.refresh_ends_at === undefined
      ? []
      : [{ at: Date.parse(record.refresh_ends_at), latest: false }];
  const [first] = [...said, ...members.flatMap((each) => endsOf(each, began))]
    .filter(({ at }) => at > now)
    .toSorted((one, other) => one.at - other.at);
  return first === undefined ? undefined : endShown(first, began, now);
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
  return at <= now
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
