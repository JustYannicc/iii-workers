// How connect learns what web-sessions says of its accounts: it reads web-sessions::accounts::list,
// from the worker that keeps web sessions, at start, every ten minutes and whenever
// web-sessions::accounts::on-changed says a site changed. An event only says which site to read
// again; whoever sends one, its content is not believed, so a lost or forged event costs at most a
// read. What the list says is applied by web-accounts.ts.
import { randomUUID } from "node:crypto";

import { Effect, Option, Schedule } from "effect";
import type { Duration } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  saidOnce,
} from "iii-effect";

import { accountsOf, services, suiteOf } from "./accounts.ts";
import { webAccountsList } from "./callees.ts";
import { webAccountChanged } from "./contracts.ts";
import { applyWebState, webMembers, webSites } from "./web-accounts.ts";
import { servedByKeeper } from "./web-keepers.ts";
import { keepKept, nextList } from "./web-kept.ts";
import { keepOpen, openBeforeRead } from "./web-open.ts";
import { keepWebReaders } from "./web-session-custody.ts";
import { pendingBeforeRead } from "./web-waits.ts";

/**
 * The id connect observes web-sessions' account events under, made at start: the engine gives an
 * observer's id to no other connection, and nobody can take this one before connect does.
 */
export const WEB_OBSERVER_ID = `connect-web-sessions-${randomUUID()}`;

/**
 * Reads web-sessions' accounts (one site's, or all) and keeps what it says. Only from the worker
 * that keeps web sessions (CONNECT_WEB_SESSION_KEEPERS), by the engine's name for the worker that
 * serves the list; with no web service described, nothing is read. False when no keeper serves the
 * list, or the engine does not say who does: then nothing was learnt.
 */
export const reconcileWebAccounts = Effect.fn("connect.reconcileWebAccounts")(
  function* reconcileWebAccounts(
    site: string | undefined,
    /** How long web-sessions has to answer; what it answered is always applied whole. */
    options: { readonly timeout?: Duration.Input } = {}
  ) {
    const log = yield* EvlogLogger;
    const known = yield* services.list;
    const sites = webSites(known);
    if (sites.length === 0 || (site !== undefined && !sites.includes(site))) {
      return true;
    }
    if (!(yield* servedByKeeper(webAccountsList.id))) {
      log.set({
        connect: { ignored: "web-sessions' list is not served by a keeper" },
      });
      return false;
    }
    const before = yield* accountsOf();
    const pending = pendingBeforeRead(before);
    const open = openBeforeRead(before);
    const list = yield* nextList;
    const { accounts } = yield* call(
      webAccountsList,
      site === undefined
        ? { include_active: true }
        : { site, include_active: true },
      options
    );
    yield* Effect.forEach(
      accounts,
      (state) => applyWebState(state, pending, open, list),
      { discard: true }
    );
    // A connected account web-sessions no longer lists (forgotten there, or its record lost) is
    // signed out as far as anyone can use it.
    const listed = new Set(
      accounts.map((each) => `${each.site}\u0000${each.account}`)
    );
    yield* Effect.forEach(
      site === undefined ? sites : [site],
      (read) =>
        Effect.gen(function* signedOut() {
          const [first] = webMembers(known, read);
          if (first === undefined) {
            return;
          }
          const unlisted = (yield* accountsOf(suiteOf(first))).filter(
            (record) => !listed.has(`${read}\u0000${record.account}`)
          );
          // Nor does it have a sign-in open there, or one kept.
          yield* Effect.forEach(
            unlisted,
            (record) => {
              const nothing = {
                account: record.account,
                active_sign_in: null,
                site: read,
                state: "needs_person" as const,
              };
              return Effect.andThen(
                keepOpen(record, nothing, open),
                keepKept(record, nothing, list)
              );
            },
            { discard: true }
          );
          const gone = unlisted.filter(
            (record) => record.status === "connected"
          );
          yield* Effect.forEach(
            gone,
            (record) =>
              applyWebState(
                {
                  account: record.account,
                  site: read,
                  state: "needs_person",
                  why: "signed_out",
                },
                undefined,
                undefined,
                list
              ),
            { discard: true }
          );
        }),
      { discard: true }
    );
    return true;
  }
);

/** Reads a site again now; one that fails is logged, and the next event or check reads it. */
export const readNow = (
  site: string,
  options?: Parameters<typeof reconcileWebAccounts>[1]
) =>
  reconcileWebAccounts(site, options).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `web-sessions' accounts on ${site} were not read`,
        cause
      )
    )
  );

/**
 * Each site's read in progress, and whether a hint came in during it. Hints arriving while a site
 * is being read ask for one more read after it, not one each: a burst of events costs two reads.
 */
const reading = new Map<string, "reading" | "again">();

/** Reads a site again on a hint, one read at a time per site. */
export const readOnHint = (site: string) => {
  // Whether this hint holds the site's read, changed only in the same step as `reading`.
  const held = { site: false };
  return Effect.gen(function* hinted() {
    if (!(yield* claim(site, held))) {
      return;
    }
    do {
      yield* readNow(site);
    } while (yield* another(site, held));
  }).pipe(
    // Interrupted while holding it: the site is free again.
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        if (held.site) {
          held.site = false;
          reading.delete(site);
        }
      })
    )
  );
};

/** Takes a site's read, in one step; when one runs, asks it for one more instead. */
const claim = (site: string, held: { site: boolean }) =>
  Effect.sync(() => {
    if (reading.has(site)) {
      reading.set(site, "again");
      return false;
    }
    reading.set(site, "reading");
    held.site = true;
    return true;
  });

/** After a read, in one step: true (and the next read taken) when a hint asked for one more, else the site is free. */
const another = (site: string, held: { site: boolean }) =>
  Effect.sync(() => {
    if (reading.get(site) === "again") {
      reading.set(site, "reading");
      return true;
    }
    reading.delete(site);
    held.site = false;
    return false;
  });

export const webAccountChangedLive = implement(webAccountChanged, ({ input }) =>
  Effect.gen(function* webAccountChangedHandler() {
    // Only connect's own observer starts a read: the engine lets nobody but the worker serving
    // web-sessions::accounts::on-changed send an activation of it.
    const invocation = yield* CurrentInvocation;
    if (invocation !== undefined && invocation.observer !== WEB_OBSERVER_ID) {
      (yield* EvlogLogger).set({
        connect: { ignored: "not an activation of connect's own observer" },
      });
      return {};
    }
    yield* readOnHint(input.site);
    return {};
  })
);

/** Who may read each web session, set again. */
const setReaders = keepWebReaders().pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("who may read web sessions was not checked", cause)
  )
);

/**
 * What web-sessions says of every account, so events lost while connect was away are made up
 * for, and who may read each session: at start and with every scheduled check. One failing leaves
 * the other done.
 */
export const syncWebSessions = Effect.all(
  [
    reconcileWebAccounts(undefined).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("web-sessions' accounts were not read", cause)
      )
    ),
    setReaders,
  ],
  { concurrency: "unbounded", discard: true }
);

/**
 * The same as connect starts, when web-sessions or the engine may not answer yet: the list is asked
 * for again after 5, 10, 20, 40 and 80 seconds, until the first answer. From then on, and where
 * nothing keeps web sessions, the scheduled check reads it.
 */
export const startWebSessions = Effect.all(
  [
    reconcileWebAccounts(undefined).pipe(
      saidOnce("reading web-sessions' accounts after the start"),
      Effect.map(Option.getOrElse(() => false)),
      Effect.repeat({
        schedule: Schedule.exponential("5 seconds"),
        times: 5,
        while: (answered) => !answered,
      })
    ),
    setReaders,
  ],
  { concurrency: "unbounded", discard: true }
);
