// connect's side of an account the web-sessions worker keeps: a person uses a service through the
// site's own pages, web-sessions holds the session and acts on the pages, and connect keeps the
// account like any other (its name, labels, default, suite and state). No session, cookie or
// password ever reaches connect.
//
// This file applies what web-sessions says of an account; web-reconcile.ts reads it from
// web-sessions::accounts::list, the only thing connect believes.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Result, Schema, Struct } from "effect";
import { EvlogLogger } from "iii-effect";

import {
  Announce,
  announceConnected,
  chosenDefault,
  createAccount,
  linkOf,
  modifyAccount,
  now,
  originOf,
  publicUrl,
  services,
  setDefault,
  storedAccount,
  suiteName,
  suiteOf,
  takeAccountIf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { WebState } from "./callees.ts";
import { AccountLabel } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { TokenStore } from "./token-store.ts";

// What web-sessions' reasons mean to a person. A payment to confirm is about one order, not the
// account: connect never shows it as a sign-in.
const REASONS = new Map([
  ["captcha", "The site wants to see that a person is there."],
  ["confirm_identity", "The site asks you to confirm who you are."],
  ["never_signed_in", "It has not been signed in yet."],
  ["second_factor", "The site asks for a second step, such as a code."],
  ["sign_in_failed", "The sign-in did not go through."],
  ["signed_out", "The site signed it out."],
]);

/** Why a web account needs a person, in words for them. */
export const reasonOf = (why: string | undefined): string =>
  why === undefined
    ? "The site needs you to sign in again."
    : (REASONS.get(why) ?? `The site needs you to sign in again (${why}).`);

/** What a person reads for a web account that needs them: web-sessions' own sentence, or why. */
const reasonFor = (state: WebState): string => state.fix ?? reasonOf(state.why);

const isLabel = Schema.is(AccountLabel);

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
  const described: AccountRecord = {
    account: state.account,
    checked_at: state.checked_at ?? at,
    connected_at: existing?.connected_at ?? at,
    identity: existing?.identity ?? webIdentityOf(state.site, state.account),
    on: {
      ...existing?.on,
      ...Object.fromEntries(
        members.map((member) => [member.id, originOf(member.api.base_url)])
      ),
    },
    scopes: existing?.scopes ?? [],
    service: suite,
    status: "connected",
  };
  return existing === undefined
    ? described
    : { ...Struct.omit(existing, ["reason", "last_error"]), ...described };
};

/**
 * Whether what web-sessions says is older than what connect last kept from it: compared by
 * web-sessions' own clock only (web_checked_at), never by connect's.
 */
const older = (state: WebState, stored: AccountRecord) =>
  state.checked_at !== undefined &&
  stored.web_checked_at !== undefined &&
  state.checked_at < stored.web_checked_at;

/** web-sessions' time of a state, kept on the record when it says one. */
const checkedBy = (record: AccountRecord, state: WebState): AccountRecord =>
  state.checked_at === undefined
    ? record
    : { ...record, web_checked_at: state.checked_at };

/**
 * The account marked as needing a person for `reason`. When it already is, for that reason, only a
 * newer time of web-sessions' is kept, so an older state cannot later pass for the newest.
 */
const waitingFor = (
  state: WebState,
  stored: AccountRecord,
  reason: string,
  at: string
): Option.Option<AccountRecord> => {
  if (stored.status === "needs_sign_in" && stored.reason === reason) {
    return state.checked_at === undefined ||
      state.checked_at === stored.web_checked_at
      ? Option.none()
      : Option.some(checkedBy(stored, state));
  }
  const kept: AccountRecord = {
    ...Struct.omit(stored, ["last_error"]),
    checked_at: state.checked_at ?? at,
    reason,
    status: "needs_sign_in",
  };
  return Option.some(
    checkedBy(
      state.why === undefined ? kept : { ...kept, last_error: state.why },
      state
    )
  );
};

/** What every web session's name starts with. */
export const WEB_SESSIONS = "connect.web.";

/** The name a web account's session is kept under: connect's, three parts, never a sign-in. */
export const webSessionName = (site: string, account: string) =>
  `${WEB_SESSIONS}${site}.${account}`;

/**
 * The site and account a stored name keeps a web session for: two parts after the prefix. A
 * sign-in of a suite named `web` (`connect.web.<account>`) has one there, and is none.
 */
export const webSessionOf = (
  name: string
): { readonly site: string; readonly account: string } | undefined => {
  const [site, account, ...more] = name.slice(WEB_SESSIONS.length).split(".");
  return name.startsWith(WEB_SESSIONS) &&
    site !== undefined &&
    site !== "" &&
    account !== undefined &&
    account !== "" &&
    more.length === 0
    ? { account, site }
    : undefined;
};

/**
 * A web account waiting for its first sign-in, kept when a person asks to connect it on connect's
 * own page, so the page shows it and web-sessions' states have an account to change. An account
 * already kept is left as it is. A new one is stored only if nothing is stored under its name yet,
 * after any session left under its name is deleted, so an old session never comes back with it;
 * when that cannot be deleted, nothing is kept. It becomes the suite's default on its first
 * sign-in, not here, so one never finished is nobody's default.
 */
export const keepWaitingWebAccount = Effect.fn("connect.keepWaitingWebAccount")(
  function* keepWaitingWebAccount(
    service: Service,
    site: string,
    account: string
  ) {
    const suite = suiteOf(service);
    const kept = yield* storedAccount({ account, service: suite });
    if (Option.isSome(kept)) {
      return { created: false, kept, why: "" };
    }
    const members = webMembers(yield* services.list, site);
    const at = yield* now;
    const record: AccountRecord = {
      ...webRecord(
        { account, site, state: "needs_person" },
        undefined,
        members.length === 0 ? [service] : members,
        suite,
        at
      ),
      last_error: "never_signed_in",
      reason: reasonOf("never_signed_in"),
      status: "needs_sign_in",
    };
    if (!(yield* createAccount(record))) {
      // Made by another request meanwhile: that one is the account, and clears its leftover.
      return {
        created: false,
        kept: yield* storedAccount({ account, service: suite }),
        why: "it was removed while it was being made. Try again.",
      };
    }
    // A session left under the name (its account removed while the store was away) goes before
    // the sign-in starts, which is before any keeper asks for it; the account goes when it cannot.
    const cleared = yield* (yield* TokenStore)
      .remove(webSessionName(site, account))
      .pipe(Effect.result);
    if (Result.isFailure(cleared)) {
      // Taken back while no session is placed for it, whatever else changed it meanwhile.
      yield* takeAccountIf(
        record,
        (stored) =>
          stored.web_session_at === undefined && stored.status !== "connected"
      );
      return {
        created: false,
        kept: Option.none<AccountRecord>(),
        why: `a session left under ${account} could not be deleted (${cleared.failure.reason}). Try again.`,
      };
    }
    // A keeper told of the leftover meanwhile (a second request's sign-in) placed nothing.
    yield* modifyAccount(
      { account, service: suite },
      ({ web_session_at: placed, ...current }) =>
        placed === undefined ? Option.none() : Option.some(current)
    );
    return { created: true, kept: Option.some(record), why: "" };
  }
);

/**
 * Takes back a waiting account this page just made, when its sign-in could not be started: only
 * while it is still exactly as made, so nothing anyone wrote since is lost.
 */
export const takeBackWaitingWebAccount = (made: AccountRecord) =>
  takeAccountIf(made, (stored) => isDeepStrictEqual(stored, made));

/**
 * Brings one account connect keeps in step with what web-sessions says of it: connected (announced
 * when it was not, and the suite's default when none is chosen), or needing a person with why
 * (announced when it was connected). Only an account connect already keeps is changed: a web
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
    if (
      state.state === "signing_in" ||
      state.why === "payment_confirmation" ||
      !isLabel(state.account)
    ) {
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
    const at = yield* now;
    // Announced from what each write replaced (a write that lost reads again and asks again), so
    // of two reads at once only the one that changed the account says so.
    if (state.state === "connected") {
      // Connected only once a keeper was told where its session is kept (web_session_at): a
      // state read before an account was removed cannot connect one made under its name since.
      const written = yield* modifyAccount(stored.value, (current) =>
        older(state, current) || current.web_session_at === undefined
          ? Option.none()
          : Option.some(
              checkedBy(webRecord(state, current, members, suite, at), state)
            )
      );
      if (
        Option.isSome(written) &&
        written.value.before.status !== "connected"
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
    if (Option.isSome(written) && written.value.before.status === "connected") {
      yield* (yield* Announce).send({
        account: state.account,
        at,
        message: `${suiteName(first)} (${state.account}) needs you to sign in again. ${reason}`,
        reason,
        service: suite,
        sign_in_url: linkOf(yield* publicUrl, written.value.after),
        status: "needs_sign_in",
      });
    }
  }
);
