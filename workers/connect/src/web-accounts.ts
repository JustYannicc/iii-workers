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
  calledOf,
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
import type { AccountEvent, Service } from "./contracts.ts";
import { rereadPages } from "./pages-reread.ts";
import { fromSaying, say, sayingOf } from "./said.ts";
import type { Said } from "./said.ts";
import { eventIdOf } from "./status-id.ts";
import { belongs, knownAmong } from "./suite-workers.ts";
import { besideCancel, keepsReason } from "./web-cancelling.ts";
import { keepKept } from "./web-kept.ts";
import { keepOpen } from "./web-open.ts";
import type { OpenBeforeRead } from "./web-open.ts";
import {
  awaitSignIn,
  older,
  recoverWait,
  shouldAnnounce,
} from "./web-waits.ts";
import type { PendingBeforeRead } from "./web-waits.ts";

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
      "not_confirmed",
      {
        code: say("web-accounts.why.not-confirmed"),
        reason: say("web-accounts.reason.not-confirmed"),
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
      "sign_in_interrupted",
      {
        code: say("web-accounts.why.sign-in-interrupted"),
        reason: say("web-accounts.reason.sign-in-interrupted"),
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

/** When a sign-in that cannot renew itself ends, counted from when web-sessions first said so. */
const endOf = (
  { checked_at: checkedAt, ends_at: endsAt }: WebState,
  existing: AccountRecord | undefined,
  at: string
): Pick<AccountRecord, "began_at" | "refresh_ends_at"> => {
  if (endsAt === undefined) {
    return {};
  }
  const began =
    existing?.refresh_ends_at === endsAt ? existing.began_at : undefined;
  return { began_at: began ?? checkedAt ?? at, refresh_ends_at: endsAt };
};

/** Since when web-sessions could not finish a check of it: gone with the first list that says no such. */
const missedOf = ({
  check_missed: missed,
}: WebState): Pick<AccountRecord, "web_missed_since"> =>
  missed === undefined ? {} : { web_missed_since: missed.since };

/** The account connected as web-sessions describes it, built on what connect already kept of it. */
export const webRecord = (
  state: WebState,
  existing: AccountRecord | undefined,
  members: readonly Service[],
  suite: string,
  at: string,
  /** What it may turn on by itself; what is on stays on. */
  mayTurnOn: (member: Service) => boolean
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
          canConnect(member) &&
          (mayTurnOn(member) || Object.hasOwn(on, member.id))
            ? [[member.id, boundOf(member)]]
            : []
        )
      ),
    },
    scopes: existing?.scopes ?? [],
    service: suite,
    status: "connected",
    ...endOf(state, existing, at),
    ...missedOf(state),
  };
  return existing === undefined
    ? described
    : {
        ...Struct.omit(existing, [
          "began_at",
          "last_error",
          "reason",
          "refresh_ends_at",
          "web_looks_again",
          "web_missed_since",
          "web_pending",
        ]),
        ...described,
      };
};

/** web-sessions' time of a state, kept on the record when it says one. */
const checkedBy = (record: AccountRecord, state: WebState): AccountRecord =>
  state.checked_at === undefined
    ? record
    : { ...record, web_checked_at: state.checked_at };

/** Whether the account needs its person already, and the state gives no new reason for it. */
const sameReason = (state: WebState, stored: AccountRecord, reason: Said) =>
  keepsReason(state, stored) ||
  (stored.status === "needs_sign_in" &&
    stored.reason !== undefined &&
    fromSaying(stored.reason).text === reason.text);

/** Whether web-sessions still looks at it again by itself: gone with the first list that says no such. */
const looksOf = ({
  looks_again: looks,
}: WebState): Pick<AccountRecord, "web_looks_again"> =>
  looks === true ? { web_looks_again: true } : {};

/**
 * The account marked as needing a person for `reason`. When it already is, for that reason, only a
 * newer time of web-sessions' is kept, so an older state cannot later pass for the newest, and
 * whether web-sessions still looks at it again.
 */
const waitingFor = (
  state: WebState,
  stored: AccountRecord,
  reason: Said,
  at: string
): Option.Option<AccountRecord> => {
  const looks = looksOf(state);
  if (sameReason(state, stored, reason)) {
    const isKnown =
      (state.checked_at === undefined ||
        state.checked_at === stored.web_checked_at) &&
      looks.web_looks_again === stored.web_looks_again;
    return isKnown
      ? Option.none()
      : Option.some(
          checkedBy(
            { ...Struct.omit(stored, ["web_looks_again"]), ...looks },
            state
          )
        );
  }
  const kept: AccountRecord = {
    ...Struct.omit(stored, [
      "last_error",
      "web_looks_again",
      "web_missed_since",
      "web_pending",
    ]),
    ...looks,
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

/** What an account that needs its person asks for: a check of a kept sign-in, or a new one. */
const askingFor = (
  who: string,
  state: WebState,
  reason: Said
): Pick<AccountEvent, "message" | "not_confirmed"> =>
  state.why === "not_confirmed"
    ? {
        message: `${who}: ${reason.text} Check it again on the Connections page.`,
        not_confirmed: true,
      }
    : { message: `${who} needs you to sign in again. ${reason.text}` };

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
        results.set(
          result.id,
          // An account that works needs nothing of its person.
          result.why === "not_confirmed" && state.state === "connected"
            ? say("web-accounts.reason.not-confirmed-connected")
            : reasonOf(result.why)
        );
      } else if (record.web_session_at !== undefined) {
        results.set(result.id, undefined);
      }
    }
    yield* (yield* Attempts).webEnded(state.site, record, results);
  });

// A refused account write cannot establish a successful sign-in, but a
// tab's own refusal is still final even when the session has been removed.
const finishFailedTabs = (state: WebState, record: AccountRecord) => {
  const failures = state.sign_ins?.filter(
    (result) => result.state === "needs_person"
  );
  return failures === undefined || failures.length === 0
    ? Effect.void
    : finishTabs({ ...state, sign_ins: failures }, record);
};

/** Its checks began or stopped being missed: no account changed, but an open page shows it as it stood. */
const showMisses = ({
  after,
  before,
}: {
  readonly after: AccountRecord;
  readonly before: AccountRecord;
}) =>
  before.web_missed_since === after.web_missed_since
    ? Effect.void
    : rereadPages;

/** The account connect keeps that a state is about, and the services of its site. */
const accountOf = Effect.fnUntraced(function* accountOf(state: WebState) {
  // A payment to confirm is about one order.
  if (state.why === "payment_confirmation" || !isLabel(state.account)) {
    return;
  }
  const members = webMembers(yield* services.list, state.site);
  const [first] = members;
  if (first === undefined) {
    return;
  }
  const suite = suiteOf(first);
  const found = yield* storedAccount({
    account: state.account,
    service: suite,
  });
  return Option.isNone(found)
    ? undefined
    : { first, stored: found.value, members, suite };
});

/**
 * Brings one account connect keeps in step with what web-sessions says of it: connected (announced
 * when it was not, and the suite's default when none is chosen), or needing a person with why
 * (announced on a new result, even on the first sign-in). Only an account connect already keeps is changed: a web
 * account is made only when a person asks to connect it on connect's page (keepWaitingWebAccount),
 * so a late state cannot bring back an account that was removed. What is older than web-sessions'
 * last time for the account is left, and every write is a compare-and-set against what was read,
 * announced only by the write that changed it. Signing in changes nothing yet.
 */
export const applyWebState = Effect.fn("connect.applyWebState")(
  function* applyWebState(
    answer: WebState,
    pending?: PendingBeforeRead,
    open?: OpenBeforeRead,
    /** Which read of web-sessions' list it is from (web-kept.ts). */
    list?: number
  ) {
    const log = yield* EvlogLogger;
    log.set({ connect: { site: answer.site, state: answer.state } });
    const about = yield* accountOf(answer);
    if (about === undefined) {
      return;
    }
    const { first, members, stored, suite } = about;
    yield* keepOpen(stored, answer, open);
    // Before a cancel holds the read back: what is kept is of another sign-in than the open one.
    yield* keepKept(stored, answer, list);
    if (yield* besideCancel(answer, stored)) {
      return;
    }
    const state = recoverWait(answer, stored, pending);
    if (state === undefined || older(state, stored)) {
      // A stale read can carry real tab results, but cannot imply a lost tab.
      return yield* finishFailedTabs(answer, stored);
    }
    if (state.state === "signing_in") {
      awaitSignIn({
        account_id: stored.account_id,
        tab: state.active_sign_in ?? undefined,
        web_checked_at: state.checked_at ?? stored.web_checked_at,
      });
      return yield* finishTabs(state, stored);
    }
    const at = yield* now;
    // Announced from what each write replaced (a write that lost reads again and asks again), so
    // of two reads at once only the one that changed the account says so.
    if (state.state === "connected") {
      // Connected only once a keeper was told where its session is kept (web_session_at): a
      // state read before an account was removed cannot connect one made under its name since.
      const attempts = yield* Attempts;
      const known = yield* knownAmong(members);
      const written = yield* modifyAccount(stored, (current) =>
        older(state, current) || current.web_session_at === undefined
          ? Option.none()
          : Option.some(
              checkedBy(
                webRecord(state, current, members, suite, at, (member) =>
                  belongs(member, known)
                ),
                state
              )
            )
      ).pipe(
        Effect.tap((change) =>
          Option.isSome(change)
            ? finishTabs(state, change.value.after)
            : finishFailedTabs(state, stored)
        ),
        attempts.withWebResult(state.site, stored.account_id)
      );
      if (Option.isNone(written)) {
        return;
      }
      yield* showMisses(written.value);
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
    const written = yield* modifyAccount(stored, (current) =>
      older(state, current)
        ? Option.none()
        : waitingFor(state, current, reason, at)
    );
    // An unchanged needs-person answer can end a second try with the same refusal.
    if (
      Option.isSome(written) ||
      Option.isNone(waitingFor(state, stored, reason, at))
    ) {
      yield* finishTabs(
        state,
        Option.isSome(written) ? written.value.after : stored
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
        !sameReason(state, written.value.before, reason)
      )
    ) {
      yield* (yield* Announce).send({
        account: state.account,
        at,
        event_id: eventIdOf(written.value.after, "needs_sign_in"),
        ...askingFor(
          `${suiteName(first)} (${calledOf(written.value.after)})`,
          state,
          reason
        ),
        reason: reason.text,
        service: suite,
        sign_in_url: renewalFor(yield* publicUrl, written.value.after, members)
          .sign_in_url,
        status: "needs_sign_in",
      });
    }
  }
);
