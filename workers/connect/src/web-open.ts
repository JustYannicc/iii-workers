// The website sign-in an account has open: its tab waits for the person, who says on the
// Connections page that they are signed in. Kept on the account, so the page says so after a
// reload, with the tab's panel closed and in every other window. web-sessions knows whether one is
// open: its list sets and clears this, and a sign-in started here is kept at once.
import { isDeepStrictEqual } from "node:util";

import { Clock, Effect, Option, Struct } from "effect";
import type { Types } from "effect";
import { raise } from "iii-effect";

import { accountsOf, modifyAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { WebState } from "./callees.ts";
import { checksFinished } from "./contracts.ts";
import type { OpenSignIn } from "./contracts.ts";
import { isHeld } from "./web-cancelling.ts";

export type WebOpen = NonNullable<AccountRecord["web_open"]>;

/** The open sign-ins known before a list is read, by account id. */
export type OpenBeforeRead = ReadonlyMap<string, string>;

export const openBeforeRead = (
  accounts: readonly AccountRecord[]
): OpenBeforeRead =>
  new Map(
    accounts.flatMap(({ account_id: id, web_open: open }) =>
      id === undefined || open === undefined ? [] : [[id, open.id]]
    )
  );

/** What web-sessions' answer makes of the open sign-in kept so far; undefined for none open. */
const openIn = (
  state: WebState,
  before: WebOpen | undefined
): WebOpen | undefined => {
  const { active_sign_in: id, active_tab: tab, active_until: until } = state;
  if (id === undefined) {
    // From a web-sessions that does not say which: it goes on for as long as the account signs in.
    return state.state === "signing_in" ? before : undefined;
  }
  if (id === null) {
    return;
  }
  const open: Types.Mutable<WebOpen> =
    before?.id === id ? { ...before } : { id };
  if (tab !== undefined) {
    open.tab = tab;
  }
  if (until !== undefined) {
    open.until = until;
  }
  return open;
};

/** Changes what is kept, and has every open Connections page read it. */
const keep = (
  record: Pick<AccountRecord, "account" | "service">,
  openOf: (stored: AccountRecord) => WebOpen | undefined
) =>
  Effect.gen(function* kept() {
    const written = yield* modifyAccount(record, (stored) => {
      const open = openOf(stored);
      if (isDeepStrictEqual(open, stored.web_open)) {
        return Option.none();
      }
      return Option.some(
        open === undefined
          ? Struct.omit(stored, ["web_open"])
          : { ...stored, web_open: open }
      );
    });
    if (Option.isSome(written)) {
      yield* raise(checksFinished, {}).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Open Connections pages were not told", error)
        )
      );
    }
  });

/** Keeps the sign-in a click just opened, and whether that click made the account. */
export const keepOpened = (
  record: AccountRecord,
  open: WebOpen,
  attempt: string
) =>
  keep(record, (stored) => {
    if (stored.account_id !== record.account_id) {
      return stored.web_open;
    }
    return stored.web_start === attempt ? { ...open, made: true } : open;
  });

/** Keeps what web-sessions' list says of the account's open sign-in. */
export const keepOpen = (
  record: AccountRecord,
  state: WebState,
  known?: OpenBeforeRead
) =>
  keep(record, (stored) => {
    if (isHeld(state, stored)) {
      return stored.web_open;
    }
    if (
      state.checked_at !== undefined &&
      stored.web_checked_at !== undefined &&
      state.checked_at < stored.web_checked_at
    ) {
      // From before what is kept: it could bring back a sign-in that has ended.
      return stored.web_open;
    }
    const open = openIn(state, stored.web_open);
    // A list read from before a sign-in opened says nothing of it.
    const opened =
      open === undefined &&
      known !== undefined &&
      stored.web_open !== undefined &&
      known.get(stored.account_id ?? "") !== stored.web_open.id;
    // Nor does one from before a sign-in ended bring it back, or put it in a newer one's place.
    const ended =
      open !== undefined &&
      known?.get(stored.account_id ?? "") === open.id &&
      stored.web_open?.id !== open.id;
    return opened || ended ? stored.web_open : open;
  });

/** Whether a sign-in's time is up; one that names no end goes on. */
const isOver = ({ until }: Pick<WebOpen, "until">, at: number) =>
  until !== undefined && Date.parse(until) <= at;

/**
 * Whether the sign-in open now is the one that made this account, no other was started for it since
 * (startedAgain), and no session was ever placed. Only then does Cancel end the account too. One
 * that never had a session, but was here before, is the person's: they remove it themselves. Both
 * are asked, since a web-sessions that does not claim an account opens sign-ins connect hears of
 * only from its list. Nor does one whose time is up count: what is open by then is another.
 */
export const madeByOpen = (
  {
    status,
    web_open: open,
    web_session_at: placed,
    web_start: maker,
  }: AccountRecord,
  at: number
): boolean =>
  open?.made === true &&
  !isOver(open, at) &&
  maker !== undefined &&
  placed === undefined &&
  status !== "connected";

/** An account once another sign-in is started for it: the one that made it is not the open one. */
export const startedAgain = (record: AccountRecord) =>
  record.web_start === undefined
    ? Effect.succeed(record)
    : modifyAccount(record, ({ web_start: _maker, ...current }) =>
        current.account_id === record.account_id
          ? Option.some(current)
          : Option.none()
      ).pipe(
        Effect.map((change) =>
          Option.isSome(change) ? change.value.after : record
        )
      );

/** The sign-ins open now, by `service/account`, for connect's own page. */
export const openSignIns = Effect.fnUntraced(function* openSignIns(
  service?: string
) {
  const at = yield* Clock.currentTimeMillis;
  return new Map(
    (yield* accountsOf(service)).flatMap((record) => {
      const { account, service: suite, web_open: kept } = record;
      if (kept === undefined) {
        return [];
      }
      const { made: _made, ...open } = kept;
      if (isOver(open, at)) {
        return [];
      }
      const shown: typeof OpenSignIn.Type = madeByOpen(record, at)
        ? { ...open, first: true }
        : open;
      return [[`${suite}/${account}`, shown] as const];
    })
  );
});
