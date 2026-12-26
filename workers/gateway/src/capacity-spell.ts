// When running dry is news: once for each time, however often it is looked at, a proxy or a gateway
// that starts again in between included. Pure; capacity-notice.ts keeps the spells and sends.
import { Schema } from "effect";

import type { Dry, KnownUse, Limit } from "./capacity-quota.ts";
import { present } from "./fields.ts";

const HOUR_MS = 3_600_000;
/** The most that has to come back, in points of one account, for running dry to be news again. */
const CAME_BACK = 50;
/** An end this far from the one told of is another one. */
const OTHER_END_MS = HOUR_MS;

/** One time a limit of the accounts of a kind was running dry. */
export const Spell = Schema.Struct({
  /** The most each account had used of the limit meanwhile, and when that renews. */
  accounts: Schema.Record(
    Schema.String,
    Schema.Struct({
      resetsAt: Schema.optionalKey(Schema.String),
      used: Schema.Finite,
    })
  ),
  deliveryId: Schema.String,
  /** When nothing is left, as it was told. */
  dry: Schema.Finite,
  /** It is over, and only what is `owed` keeps it. */
  over: Schema.optionalKey(Schema.Boolean),
  /** Notices of this limit that are over and still to be taken back. */
  owed: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The queue has the notice. */
  told: Schema.Boolean,
  /** Told of as used up, not as a forecast. */
  usedUp: Schema.Boolean,
});
type Kept = typeof Spell.Type;
type Most = Kept["accounts"][string];

/** What one look finds of a limit. */
export interface Look {
  readonly accounts: readonly KnownUse[];
  readonly dry: Dry | undefined;
  readonly limit: Limit;
  readonly now: number;
}

/**
 * Whether the window is another one: its reset moved by hours, where what a vendor rounds or counts
 * down moves it by less, or it renewed and nobody read the next one yet.
 */
const hasRenewed = (before: Most, { resetsAt, used = 100 }: KnownUse) =>
  used < before.used &&
  before.resetsAt !== undefined &&
  (resetsAt === undefined ||
    Date.parse(resetsAt) - Date.parse(before.resetsAt) >= HOUR_MS);

interface Back {
  /** Given back by a renewal before the end that was told: the forecast had it. */
  readonly counted: number;
  /** Given back by a used reset, a later renewal or another account. */
  readonly news: number;
}

/** What came back of one account, in points. One that nobody has read since tells nothing. */
const backOf = (
  before: Most | undefined,
  account: KnownUse,
  { dry, now }: { readonly dry: number; readonly now: number }
): Back => {
  const { isOld, used } = account;
  if (used === undefined || isOld === true) {
    return { counted: 0, news: 0 };
  }
  if (before === undefined) {
    return { counted: 0, news: 100 - used };
  }
  if (!hasRenewed(before, account)) {
    return { counted: 0, news: Math.max(0, before.used - used) };
  }
  // A used reset gives back before the limit's own time.
  return Date.parse(before.resetsAt ?? "") <= Math.min(dry, now)
    ? { counted: before.used, news: 0 }
    : { counted: 0, news: before.used };
};

/** Each account's most, a renewal that the forecast counted being a new start. */
const mostOf = (
  { accounts: before, dry }: Kept,
  { accounts, now }: Look
): Kept["accounts"] => ({
  ...before,
  ...Object.fromEntries(
    accounts.flatMap((account) => {
      const { index, isOld, resetsAt, used } = account;
      const last = before[index];
      if (used === undefined || (last === undefined && isOld === true)) {
        return [];
      }
      const isNew = backOf(last, account, { dry, now }).counted > 0;
      return [
        [
          index,
          {
            used: isNew ? used : Math.max(last?.used ?? 0, used),
            ...present({ resetsAt: resetsAt ?? last?.resetsAt }),
          },
        ],
      ];
    })
  ),
});

/** A new time of running dry. One nobody has read was counted as whole. */
const begun = (
  accounts: readonly KnownUse[],
  dry: Dry,
  deliveryId: string
): Kept => ({
  accounts: Object.fromEntries(
    accounts.map(({ index, resetsAt, used = 0 }) => [
      index,
      { used, ...present({ resetsAt }) },
    ])
  ),
  deliveryId,
  dry: dry.at,
  told: false,
  usedUp: dry.usedUp,
});

/**
 * What was used of the accounts that can give it back: not of one that is gone or signed out since,
 * nor of one that the longer limit holds back.
 */
const goneOf = ({ accounts: before }: Kept, accounts: readonly KnownUse[]) => {
  let gone = 0;
  for (const { index, isHeld, isOld, used } of accounts) {
    if (used !== undefined && isHeld !== true && isOld !== true) {
      gone += before[index]?.used ?? 0;
    }
  }
  return gone;
};

/**
 * The time of running dry that this look belongs to, or none. It ends when enough quota came back:
 * half of what was gone or half an account of the longest limit, most of what was gone of the five
 * hours, whose accounts renew one after the other all day; of the accounts that can give any back.
 * While it still runs dry only what the forecast had not counted ends it, and only for a later end.
 *
 * A forecast that was wrong, by a pace that changed, leaves one more thing to tell: that nothing is
 * left.
 */
export const spellAt = (
  before: Kept | undefined,
  look: Look,
  deliveryId: string
): Kept | undefined => {
  const { accounts, dry, limit, now } = look;
  if (before === undefined) {
    return dry === undefined ? undefined : begun(accounts, dry, deliveryId);
  }
  const gone = goneOf(before, accounts);
  const enough =
    limit === "long" ? Math.min(CAME_BACK, gone / 2) : (gone * 3) / 4;
  let news = 0;
  let counted = 0;
  for (const account of accounts) {
    const back = backOf(before.accounts[account.index], account, {
      dry: before.dry,
      now,
    });
    news += back.news;
    counted += back.counted;
  }
  if (dry === undefined) {
    const isOver = news + counted > 0 && news + counted >= enough;
    return isOver
      ? undefined
      : {
          ...before,
          accounts: news > 0 ? before.accounts : mostOf(before, look),
        };
  }
  const isBack = news > 0 && news >= enough;
  const isEnd = before.told && dry.usedUp && !before.usedUp;
  const later = dry.at - before.dry;
  if (
    (isBack && later > OTHER_END_MS) ||
    (isEnd && Math.abs(later) > OTHER_END_MS)
  ) {
    return begun(accounts, dry, deliveryId);
  }
  const spell = {
    ...before,
    // What came back stays noted until it ends the spell.
    accounts: news > 0 ? before.accounts : mostOf(before, look),
    // An end that came as it was told needs no second word.
    usedUp: before.usedUp || dry.usedUp,
  };
  return before.told ? spell : { ...spell, dry: dry.at, usedUp: dry.usedUp };
};
