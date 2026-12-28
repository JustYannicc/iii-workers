// Where a web account's session is kept: a secret connect owns, which only connect and the workers
// that keep web sessions (CONNECT_WEB_SESSION_KEEPERS) can read and replace. Such a worker asks for
// it on a sign-in's first save. Only for an account connect keeps, which a person makes by asking
// to connect it on connect's page: neither this nor anything an event says makes one, so an
// account that was removed stays removed. Removing an account deletes its session first.
//
// The whole life of that secret is here, from the account made on the page (which clears what was
// left under its name) to who may read it and its deletion; web-accounts.ts applies what
// web-sessions says of an account.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Redacted, Result, Struct } from "effect";
import { call, callerName, EvlogLogger, implement } from "iii-effect";

import {
  createAccount,
  withNewAccountId,
  accountAt,
  isTitle,
  membersOf,
  namedBy,
  modifyAccount,
  now,
  readStoredAccount,
  services,
  storedAccount,
  suiteOf,
  takeAccountIf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { webForget } from "./callees.ts";
import { UnknownService, webClaim, webSession } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { notAKeeper, unavailable as serviceUnavailable } from "./failures.ts";
import { Operator } from "./operator.ts";
import { say, sayingOf } from "./said.ts";
import { belongs, knownAmong } from "./suite-workers.ts";
import { secretRef, TokenStore, WORKER } from "./token-store.ts";
import {
  reasonOf,
  webMembers,
  webRecord,
  webSites,
  whyOf,
} from "./web-accounts.ts";
import { servedByKeeper } from "./web-keepers.ts";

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
    account: string,
    /** Whether the person chose the name (`named` on the account), rather than connect. */
    named: boolean,
    app?: AccountRecord["web_app"],
    attempt: string = crypto.randomUUID()
  ) {
    const suite = suiteOf(service);
    const held = yield* readStoredAccount(suite, account);
    if (held._tag === "present") {
      return {
        created: false,
        kept: Option.some(held.value),
        why: say("said.nothing"),
      };
    }
    if (held._tag === "unreadable") {
      return {
        created: false,
        kept: Option.none<AccountRecord>(),
        why: say("web-session-custody.unreadable"),
      };
    }
    if (yield* isTitle(suite, account)) {
      // The person calls another account that: approvals would name the wrong one.
      return {
        created: false,
        kept: Option.none<AccountRecord>(),
        why: say("web-session-custody.name-taken"),
      };
    }
    const members = webMembers(yield* services.list, site);
    const known = yield* knownAmong(members);
    const at = yield* now;
    // Its id is made now, so the record kept here is the one stored, which a take-back compares.
    const waiting = withNewAccountId({
      ...webRecord(
        { account, site, state: "needs_person" },
        undefined,
        members.length === 0 ? [service] : members,
        suite,
        at,
        (member) => member.id === service.id || belongs(member, known)
      ),
      last_error: sayingOf(whyOf("never_signed_in")),
      ...namedBy(undefined, named),
      reason: sayingOf(reasonOf("never_signed_in")),
      status: "needs_sign_in",
      web_start: attempt,
    });
    const record = app === undefined ? waiting : { ...waiting, web_app: app };
    // Connect serializes creation and removal. Clear leftovers before a keeper
    // can claim this new row, so cleanup cannot touch that sign-in's first save.
    const cleared = yield* (yield* TokenStore)
      .remove(webSessionName(site, account))
      .pipe(Effect.result);
    if (Result.isFailure(cleared)) {
      return {
        created: false,
        kept: Option.none<AccountRecord>(),
        // The store's own message is iii's secrets worker's text, so only the fact is said.
        why: say("web-session-custody.leftover-not-deleted"),
      };
    }
    if (!(yield* createAccount(record))) {
      // Made by another request meanwhile: that one is the account, and clears its leftover.
      return {
        created: false,
        kept: yield* storedAccount({ account, service: suite }),
        why: say("web-session-custody.removed-meanwhile"),
      };
    }
    return {
      created: true,
      kept: Option.some(record),
      why: say("said.nothing"),
    };
  }
);

/**
 * Takes back a waiting account this page just made, when its sign-in could not be started: only
 * while it is still exactly as made, so nothing anyone wrote since is lost. The sign-in that opened
 * for it is no such thing: it ended with the start.
 */
export const takeBackWaitingWebAccount = (
  made: AccountRecord,
  attempt: string
) =>
  takeAccountIf(
    made,
    (stored) =>
      stored.web_start === attempt &&
      isDeepStrictEqual(
        Struct.omit(stored, ["web_open"]),
        Struct.omit(made, ["web_open"])
      )
  );

const forKeeper = Effect.fnUntraced(function* forKeeper(site: string) {
  const log = yield* EvlogLogger;
  log.set({ connect: { site } });
  const caller = yield* callerName;
  const { webKeepers } = yield* Operator;
  if (caller === undefined || !webKeepers.includes(caller)) {
    return yield* notAKeeper(say("web-session-custody.not-a-keeper"));
  }
  const known = yield* services.list;
  const members = webMembers(known, site);
  const [first] = members;
  if (first === undefined) {
    return yield* new UnknownService({
      known: webSites(known),
      service: site,
    });
  }
  return { first, suite: suiteOf(first), webKeepers };
});

// Only the opening that created the row may still take it back. Any other
// start (including a direct start with no opening id) retires that right
// before publishing its pending sign-in. No session is created or read here.
export const webClaimLive = implement(
  webClaim,
  ({ account, site, opening_id: opening }) =>
    Effect.gen(function* claim() {
      const { first, suite } = yield* forKeeper(site);
      const key = { account, service: suite };
      const change = yield* modifyAccount(key, ({ web_start: start, ...row }) =>
        start === undefined || start === opening
          ? Option.none()
          : Option.some(row)
      );
      if (Option.isSome(change)) {
        return {};
      }
      // Cleanup may have won the swap. Never open a tab for a missing row.
      const kept = yield* accountAt(suite, account, first.id);
      if (kept.web_start !== undefined && kept.web_start !== opening) {
        return yield* serviceUnavailable(
          site,
          say("web-session-custody.removed-meanwhile")
        );
      }
      return {};
    })
);

export const webSessionLive = implement(webSession, ({ account, site }) =>
  Effect.gen(function* webSessionHandler() {
    const { first, suite, webKeepers } = yield* forKeeper(site);
    // Only for an account connect keeps (AccountNotFound otherwise).
    const kept = accountAt(suite, account, first.id);
    yield* kept;
    const name = webSessionName(site, account);
    const readers = readersFor(webKeepers);
    const store = yield* TokenStore;
    // Created as {} (no session yet; iii's secrets worker refuses an empty value) the first time,
    // written only if absent, so a kept session is never replaced.
    const created = yield* store
      .write(name, Redacted.make("{}"), Option.none(), readers)
      .pipe(unavailable);
    // One already there gets exactly these readers again: a keeper taken off the list, or a reader
    // some other worker added, is taken off.
    if (!created) {
      const present = yield* store.readersOf(name).pipe(unavailable);
      const readable =
        Option.isSome(present) &&
        (sameReaders(present.value, readers) ||
          (yield* store.setReaders(name, readers).pipe(unavailable)));
      if (!readable) {
        return yield* serviceUnavailable(
          "secrets",
          // The reference's name holds the account's label, so it is not said.
          say("web-session-custody.deleted")
        );
      }
    }
    // Removed while this ran: its deletes may have come before the write, so this one is the last.
    // Removal deletes the record before its last delete, so one side or the other deletes, unless
    // that delete fails; connecting the name again deletes what is left then.
    const record = yield* kept.pipe(
      Effect.catchTag("AccountNotFound", (gone) =>
        store.remove(name).pipe(unavailable, Effect.andThen(Effect.fail(gone)))
      )
    );
    // From now on web-sessions' states may connect the account.
    if (record.web_session_at === undefined) {
      const at = yield* now;
      yield* modifyAccount(record, ({ web_start: _opening, ...current }) =>
        current.web_session_at === undefined
          ? Option.some({ ...current, web_session_at: at })
          : Option.none()
      );
    }
    return { consumers: [WORKER, ...readers], secret: secretRef(name) };
  })
);

/**
 * Gives every web session exactly connect and the keepers named now as its readers, taking off
 * anyone else: at start and with every scheduled check, so a change to CONNECT_WEB_SESSION_KEEPERS
 * holds from the next start, and a reader another worker added is taken off again. Between two
 * runs any worker can add itself (iii's secrets worker checks no caller of `secrets::access`).
 */
export const keepWebReaders = Effect.fn("connect.keepWebReaders")(
  function* keepWebReaders() {
    const { webKeepers } = yield* Operator;
    const readers = readersFor(webKeepers);
    const store = yield* TokenStore;
    const known = yield* services.list;
    const off = (yield* store.readersUnder(WEB_SESSIONS)).filter(
      (secret) =>
        webSessionOf(secret.name) !== undefined &&
        !sameReaders(secret.readers, readers)
    );
    // Each on its own: one the store fails on leaves the others to be set.
    const done = yield* Effect.forEach(
      off,
      ({ name }) =>
        Effect.gen(function* resetOne() {
          const { account = "", site = "" } = webSessionOf(name) ?? {};
          const [first] = webMembers(known, site);
          // A session whose account is gone (a removal whose delete failed) gets no new reader;
          // connecting the name again deletes it.
          if (
            first === undefined ||
            Option.isNone(
              yield* storedAccount({ account, service: suiteOf(first) })
            )
          ) {
            return "orphan" as const;
          }
          return (yield* store.setReaders(name, readers))
            ? ("reset" as const)
            : ("gone" as const);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`who may read ${name} was not set`, cause).pipe(
              Effect.as("failed" as const)
            )
          )
        ),
      { concurrency: 4 }
    );
    (yield* EvlogLogger).set({
      connect: {
        web_readers: {
          failed: done.filter((one) => one === "failed").length,
          orphans: done.filter((one) => one === "orphan").length,
          reset: done.filter((one) => one === "reset").length,
        },
      },
    });
  }
);

/** A failure of iii's secrets worker, as connect's functions report it. */
// The store's own message is iii's secrets worker's text, so only the fact is said.
const unavailable = Effect.mapError(() =>
  serviceUnavailable("secrets", say("web-session-custody.store-silent"))
);

/** Who besides connect reads a web session: the keepers. */
const readersFor = (keepers: readonly string[]) =>
  keepers.filter((keeper) => keeper !== WORKER);

/** The same readers, in any order, each counted once. */
const sameReaders = (have: readonly string[], want: readonly string[]) => {
  const had = new Set(have);
  const wanted = new Set(want);
  return (
    had.size === wanted.size && [...wanted].every((reader) => had.has(reader))
  );
};

/** The web-sessions sites a suite's services use: none for a suite that is not a site's. */
export const sitesOf = Effect.fnUntraced(function* sitesOf(suite: string) {
  return webSites(yield* membersOf(suite));
});

/**
 * Deletes an account's sessions for every site the suite's services use. One that cannot be
 * deleted fails it (ServiceUnavailable): removing the account stops there, so a session never
 * outlives its account to come back when the name is used again.
 */
export const deleteWebSessions = Effect.fn("connect.deleteWebSessions")(
  function* deleteWebSessions(sites: readonly string[], account: string) {
    const store = yield* TokenStore;
    yield* Effect.forEach(
      sites,
      (site) => store.remove(webSessionName(site, account)).pipe(unavailable),
      { concurrency: "unbounded", discard: true }
    );
  }
);

/**
 * Deletes what a sign-in saving just then left of the sessions of an account whose record is gone.
 * One that stays is deleted when the name is connected again.
 */
export const deleteLeftSessions = (sites: readonly string[], account: string) =>
  deleteWebSessions(sites, account).pipe(
    Effect.catchTag("ServiceUnavailable", ({ reason }) =>
      Effect.logWarning(`its session was not deleted again: ${reason}`)
    )
  );

/**
 * Has web-sessions forget an account's sessions, once connect has deleted them: only through a
 * keeper, so an account's name goes to no other worker. One that does not answer is logged.
 */
export const forgetAtWebSessions = Effect.fn("connect.forgetAtWebSessions")(
  function* forgetAtWebSessions(sites: readonly string[], account: string) {
    if (sites.length === 0) {
      return;
    }
    if (!(yield* servedByKeeper(webForget.id))) {
      yield* Effect.logWarning(
        `web-sessions' forget is not served by a keeper: ${account}'s session was deleted, and web-sessions was not told`
      );
      return;
    }
    yield* Effect.forEach(
      sites,
      (site) =>
        call(webForget, { account, site }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `web-sessions did not forget ${account} on ${site}`,
              cause
            )
          )
        ),
      { discard: true }
    );
  }
);
