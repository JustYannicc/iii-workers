// Where a web account's session is kept: a secret connect owns, which only connect and the workers
// that keep web sessions (CONNECT_WEB_SESSION_KEEPERS) can read and replace. Such a worker asks for
// it on a sign-in's first save. Only for an account connect keeps, which a person makes by asking
// to connect it on connect's page: neither this nor anything an event says makes one, so an
// account that was removed stays removed. Removing an account deletes its session first.
import { Effect, Option, Redacted } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  findAccount,
  membersOf,
  modifyAccount,
  now,
  services,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import { webForget } from "./callees.ts";
import {
  NotAKeeper,
  ServiceUnavailable,
  UnknownService,
  webSession,
} from "./contracts.ts";
import { Operator } from "./operator.ts";
import { secretRef, TokenStore, WORKER } from "./token-store.ts";
import {
  WEB_SESSIONS,
  webMembers,
  webSessionName,
  webSessionOf,
  webSites,
} from "./web-accounts.ts";
import { servedByKeeper } from "./web-keepers.ts";

export const webSessionLive = implement(webSession, ({ account, site }) =>
  Effect.gen(function* webSessionHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { site } });
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    const { webKeepers } = yield* Operator;
    if (caller === undefined || !webKeepers.includes(caller)) {
      return yield* new NotAKeeper({
        reason: `only ${webKeepers.join(", ")} keeps web sessions`,
      });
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
    const suite = suiteOf(first);
    // Only for an account connect keeps (AccountNotFound otherwise).
    const kept = findAccount(suite, account, first.id);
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
        return yield* new ServiceUnavailable({
          reason: `${name} was deleted while connect looked at it; try again`,
          service: "secrets",
        });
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
      yield* modifyAccount(record, (current) =>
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
const unavailable = Effect.mapError(
  ({ reason }: { readonly reason: string }) =>
    new ServiceUnavailable({ reason, service: "secrets" })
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
