// connect's side of an account the web-sessions worker keeps: a person uses a service through the
// site's own pages, web-sessions holds the session and acts on the pages, and connect keeps the
// account like any other (its name, labels, default, suite and state). No session, cookie or
// password ever reaches connect.
//
// This file applies what web-sessions says of an account; web-reconcile.ts reads it from
// web-sessions::accounts::list, the only thing connect believes.
import { Effect, Option, Schema, Struct } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  Announce,
  announceConnected,
  chosenDefault,
  renewalFor,
  modifyAccount,
  now,
  onOf,
  boundOf,
  publicUrl,
  services,
  setDefault,
  storedAccount,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import type { WebState } from "./callees.ts";
import { canConnect } from "./connection-status.ts";
import { AccountLabel } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { fromSaying, say, sayingOf } from "./said.ts";
import type { Said } from "./said.ts";

// What web-sessions' reasons mean to a person, each with the code as connect keeps it. A payment
// to confirm is about one order, not the account: connect never shows it as a sign-in.
const REASONS = new Map<string, { readonly code: Said; readonly reason: Said }>(
  [
    [
      "consent",
      {
        code: say("web-accounts.why.consent"),
        reason: say("web-accounts.reason.consent"),
      },
    ],
    [
      "unexpected_redirect",
      {
        code: say("web-accounts.why.unexpected-redirect"),
        reason: say("web-accounts.reason.unexpected-redirect"),
      },
    ],
    [
      "captcha",
      {
        code: say("web-accounts.why.captcha"),
        reason: say("web-accounts.reason.captcha"),
      },
    ],
    [
      "confirm_identity",
      {
        code: say("web-accounts.why.confirm-identity"),
        reason: say("web-accounts.reason.confirm-identity"),
      },
    ],
    [
      "never_signed_in",
      {
        code: say("web-accounts.why.never-signed-in"),
        reason: say("web-accounts.reason.never-signed-in"),
      },
    ],
    [
      "second_factor",
      {
        code: say("web-accounts.why.second-factor"),
        reason: say("web-accounts.reason.second-factor"),
      },
    ],
    [
      "account_not_found",
      {
        code: say("web-accounts.why.account-not-found"),
        reason: say("web-accounts.reason.account-not-found"),
      },
    ],
    [
      "check_refused",
      {
        code: say("web-accounts.why.check-refused"),
        reason: say("web-accounts.reason.check-refused"),
      },
    ],
    [
      "sign_in_incomplete",
      {
        code: say("web-accounts.why.sign-in-incomplete"),
        reason: say("web-accounts.reason.sign-in-incomplete"),
      },
    ],
    [
      "sign_in_unavailable",
      {
        code: say("web-accounts.why.sign-in-unavailable"),
        reason: say("web-accounts.reason.sign-in-unavailable"),
      },
    ],
    [
      "sign_in_failed",
      {
        code: say("web-accounts.why.sign-in-failed"),
        reason: say("web-accounts.reason.sign-in-failed"),
      },
    ],
    [
      "signed_out",
      {
        code: say("web-accounts.why.signed-out"),
        reason: say("web-accounts.reason.signed-out"),
      },
    ],
  ]
);

/**
 * Why a web account needs a person, in words for them. A code connect does not know is
 * web-sessions' text, so it is not repeated.
 */
export const reasonOf = (why: string | undefined): Said =>
  (why === undefined ? undefined : REASONS.get(why)?.reason) ??
  say("web-accounts.reason.other");

/** web-sessions' code as connect keeps it: one it knows, else `unknown`. */
export const whyOf = (why: string): Said =>
  REASONS.get(why)?.code ?? say("web-accounts.why.unknown");

/**
 * What a person reads for a web account that needs them, in connect's words for why: web-sessions'
 * own sentence (`fix`) is another worker's text, so it is not kept.
 */
const reasonFor = ({ why, check_status: status }: WebState): Said =>
  why === "check_refused" &&
  status !== undefined &&
  Number.isInteger(status) &&
  status >= 400 &&
  status <= 999
    ? say("web-accounts.reason.check-status", { status })
    : reasonOf(why);

const isLabel = Schema.is(AccountLabel);

/** Whether a service is used through a site's own pages, signed in by web-sessions. */
export const isWebSession = (service: Service) =>
  service.auth.type === "web_session";

/** The services connect describes for one web-sessions site. */
export const webMembers = (
  known: readonly Service[],
  site: string
): readonly Service[] =>
  known.filter(
    (service) =>
      service.auth.type === "web_session" && service.auth.site === site
  );

/** The web-sessions sites a suite's services use. */
export const webSites = (members: readonly Service[]): readonly string[] => [
  ...new Set(
    members.flatMap((service) =>
      service.auth.type === "web_session" ? [service.auth.site] : []
    )
  ),
];

/**
 * Who a web account is: itself, per name. web-sessions reads no one off a site, so each account
 * counts as its own person.
 */
const webIdentityOf = (site: string, account: string) => ({
  id: `${site}:${account}`,
  name: account,
});

/** The account connected as web-sessions describes it, built on what connect already kept of it. */
export const webRecord = (
  state: WebState,
  existing: AccountRecord | undefined,
  members: readonly Service[],
  suite: string,
  at: string
): AccountRecord => {
  const on = existing === undefined ? {} : onOf(existing);
  const described: AccountRecord = {
    account: state.account,
    checked_at: state.checked_at ?? at,
    connected_at: existing?.connected_at ?? at,
    identity: existing?.identity ?? webIdentityOf(state.site, state.account),
    on: {
      ...on,
      ...Object.fromEntries(
        members.flatMap((member) =>
          canConnect(member) ? [[member.id, boundOf(member)]] : []
        )
      ),
    },
    scopes: existing?.scopes ?? [],
    service: suite,
    status: "connected",
  };
  return existing === undefined
    ? described
    : {
        ...Struct.omit(existing, ["reason", "last_error", "web_pending"]),
        ...described,
      };
};

/** web-sessions' time of a state, kept on the record when it says one. */
const checkedBy = (record: AccountRecord, state: WebState): AccountRecord =>
  state.checked_at === undefined
    ? record
    : { ...record, web_checked_at: state.checked_at };

// Only a wait Connect has seen can finish with the same message twice in a row. Each is kept
// with web-sessions' time when it started: an answer read before then cannot finish it.
const signingIn = new Map<string, string | undefined>();

/** A sign-in started for `record`: the next newer answer finishes it, even with the same reason. */
export const awaitSignIn = (record: {
  readonly account_id?: string | undefined;
  readonly web_checked_at?: string | undefined;
}) => {
  const id = record.account_id;
  if (id === undefined) {
    return;
  }
  // Two signs of one start (its answer and a list read) keep the later time.
  const held = signingIn.get(id);
  signingIn.set(
    id,
    held !== undefined &&
      (record.web_checked_at === undefined || held > record.web_checked_at)
      ? held
      : record.web_checked_at
  );
};

const beforeWait = (id: string | undefined, checked: string) => {
  const since = id === undefined ? undefined : signingIn.get(id);
  return since !== undefined && checked <= since;
};

// If another tab already connected the account, the keeper reports the
// timeout of this tab without changing the account's check time.
const lateTimeout = (state: WebState, stored: AccountRecord) =>
  state.state === "connected" &&
  state.checked_at === stored.web_checked_at &&
  state.sign_ins?.some(
    (result) =>
      result.id === stored.web_pending &&
      result.state === "needs_person" &&
      result.why === "sign_in_incomplete"
  ) === true;

// Otherwise a pending reconnect needs a result newer than both the saved check and
// any later check the keeper reported while opening the tab.
const older = (state: WebState, stored: AccountRecord) => {
  const checked = state.checked_at;
  if (checked === undefined) {
    // Connect's own signed-out state for a missing account has no keeper time.
    return (
      stored.web_pending !== undefined &&
      stored.web_checked_at !== undefined &&
      state.state === "connected"
    );
  }
  const saved = stored.web_checked_at;
  if (saved !== undefined && checked < saved) {
    return true;
  }
  return (
    stored.web_pending !== undefined &&
    state.state !== "signing_in" &&
    (checked === saved || beforeWait(stored.account_id, checked)) &&
    !lateTimeout(state, stored)
  );
};

/** Announce a change, or the end of a wait even when the answer is unchanged. */
const shouldAnnounce = (
  before: AccountRecord,
  state: WebState,
  changed: boolean
) => {
  const id = before.account_id;
  if (id === undefined || !signingIn.has(id)) {
    return changed;
  }
  // A state without a time is connect's own (web-sessions no longer lists the account), never
  // a stale read of web-sessions', so it ends the wait.
  if (
    state.checked_at !== undefined &&
    beforeWait(id, state.checked_at) &&
    !lateTimeout(state, before)
  ) {
    return false;
  }
  signingIn.delete(id);
  return true;
};

const sameReason = (stored: AccountRecord, reason: Said) =>
  stored.status === "needs_sign_in" &&
  stored.reason !== undefined &&
  fromSaying(stored.reason).text === reason.text;

/**
 * The account marked as needing a person for `reason`. When it already is, for that reason, only a
 * newer time of web-sessions' is kept, so an older state cannot later pass for the newest.
 */
const waitingFor = (
  state: WebState,
  stored: AccountRecord,
  reason: Said,
  at: string
): Option.Option<AccountRecord> => {
  if (sameReason(stored, reason)) {
    return state.checked_at === undefined ||
      state.checked_at === stored.web_checked_at
      ? Option.none()
      : Option.some(checkedBy(stored, state));
  }
  const kept: AccountRecord = {
    ...Struct.omit(stored, ["last_error", "web_pending"]),
    checked_at: state.checked_at ?? at,
    reason: sayingOf(reason),
    status: "needs_sign_in",
  };
  return Option.some(
    checkedBy(
      state.why === undefined
        ? kept
        : { ...kept, last_error: sayingOf(whyOf(state.why)) },
      state
    )
  );
};

// The keeper can report several completed tabs in one read, including while
// another is opening. Only an older keeper reports solely by account.
const finishTabs = (state: WebState, record: AccountRecord) =>
  Effect.gen(function* outcomes() {
    const results = new Map<string | undefined, Said | undefined>();
    if (state.sign_ins === undefined && state.state !== "signing_in") {
      results.set(
        undefined,
        state.state === "connected" ? undefined : reasonFor(state)
      );
    }
    for (const result of state.sign_ins ?? []) {
      if (result.state === "needs_person") {
        results.set(result.id, reasonOf(result.why));
      } else if (record.web_session_at !== undefined) {
        results.set(result.id, undefined);
      }
    }
    yield* (yield* Attempts).webEnded(state.site, record, results);
  });

/**
 * Brings one account connect keeps in step with what web-sessions says of it: connected (announced
 * when it was not, and the suite's default when none is chosen), or needing a person with why
 * (announced on a new result, even on the first sign-in). Only an account connect already keeps is changed: a web
 * account is made only when a person asks to connect it on connect's page (keepWaitingWebAccount),
 * so a late state cannot bring back an account that was removed. What is older than web-sessions'
 * last time for the account is left, and every write is a compare-and-set against what was read,
 * announced only by the write that changed it. Signing in changes nothing yet, and a payment to
 * confirm is about one order.
 */
export const applyWebState = Effect.fn("connect.applyWebState")(
  function* applyWebState(state: WebState) {
    const log = yield* EvlogLogger;
    log.set({ connect: { site: state.site, state: state.state } });
    if (state.why === "payment_confirmation" || !isLabel(state.account)) {
      return;
    }
    const members = webMembers(yield* services.list, state.site);
    const [first] = members;
    if (first === undefined) {
      return;
    }
    const suite = suiteOf(first);
    const stored = yield* storedAccount({
      account: state.account,
      service: suite,
    });
    if (Option.isNone(stored) || older(state, stored.value)) {
      return;
    }
    const id = stored.value.account_id;
    if (state.state === "signing_in") {
      awaitSignIn({
        account_id: id,
        web_checked_at: state.checked_at ?? stored.value.web_checked_at,
      });
      return yield* finishTabs(state, stored.value);
    }
    const at = yield* now;
    // Announced from what each write replaced (a write that lost reads again and asks again), so
    // of two reads at once only the one that changed the account says so.
    if (state.state === "connected") {
      // Connected only once a keeper was told where its session is kept (web_session_at): a
      // state read before an account was removed cannot connect one made under its name since.
      const attempts = yield* Attempts;
      const written = yield* modifyAccount(stored.value, (current) =>
        older(state, current) || current.web_session_at === undefined
          ? Option.none()
          : Option.some(
              checkedBy(webRecord(state, current, members, suite, at), state)
            )
      ).pipe(
        Effect.tap((change) =>
          Option.isSome(change)
            ? finishTabs(state, change.value.after)
            : Effect.void
        ),
        attempts.withWebResult(state.site, stored.value.account_id)
      );
      if (Option.isNone(written)) {
        return;
      }
      if (
        shouldAnnounce(
          written.value.before,
          state,
          written.value.before.status !== "connected" ||
            written.value.before.web_pending !== undefined
        )
      ) {
        // The suite's first account to sign in is its default, unless one is chosen.
        if (Option.isNone(yield* chosenDefault(suite))) {
          yield* setDefault(suite, state.account);
        }
        yield* announceConnected(suiteName(first), written.value.after, at);
      }
      return;
    }
    const reason = reasonFor(state);
    const written = yield* modifyAccount(stored.value, (current) =>
      older(state, current)
        ? Option.none()
        : waitingFor(state, current, reason, at)
    );
    // An unchanged needs-person answer can end a second try with the same refusal.
    if (
      Option.isSome(written) ||
      Option.isNone(waitingFor(state, stored.value, reason, at))
    ) {
      yield* finishTabs(
        state,
        Option.isSome(written) ? written.value.after : stored.value
      );
    }
    if (Option.isNone(written)) {
      return;
    }
    // A newer check time keeps older answers out. While a sign-in is waiting only its own answer
    // speaks, so nothing older retires Continue on an open page; otherwise a new reason does.
    if (
      shouldAnnounce(
        written.value.before,
        state,
        !sameReason(written.value.before, reason)
      )
    ) {
      yield* (yield* Announce).send({
        account: state.account,
        at,
        message: `${suiteName(first)} (${state.account}) needs you to sign in again. ${reason.text}`,
        reason: reason.text,
        service: suite,
        sign_in_url: renewalFor(yield* publicUrl, written.value.after, members)
          .sign_in_url,
        status: "needs_sign_in",
      });
    }
  }
);
