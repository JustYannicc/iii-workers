// Cancel on a web account's open sign-in, from its row on connect's page. The page cannot know
// whether the sign-in finished as the person pressed it, so connect decides, on the stored record:
// the account goes only while the very sign-in that made it is open and no session was ever placed
// for it. One that was here before stays, whatever became of its sign-ins: web-sessions ends the
// open one and puts the account back as it was.
import { Clock, Effect, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  accountIdOf,
  deleteAccount,
  storedAccount,
  suiteName,
  suiteOfAccounts,
  takeAccountIf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { webEndSignIn } from "./callees.ts";
import { webCancelFn } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { announceRemoved } from "./functions.ts";
import { forgetInputs } from "./inputs.ts";
import { moveTold } from "./notices.ts";
import { endedByPerson, noteCancel, wasEnded } from "./web-cancelling.ts";
import { servedByKeeper } from "./web-keepers.ts";
import { changingAccount } from "./web-links.ts";
import { madeByOpen } from "./web-open.ts";
import { readNow } from "./web-reconcile.ts";
import {
  deleteLeftSessions,
  forgetAtWebSessions,
  sitesOf,
} from "./web-session-custody.ts";

/** Ends a first sign-in with the account it made. */
const endWithAccount = (
  record: AccountRecord,
  service: Service,
  isStillOpen: (stored: AccountRecord) => boolean
) =>
  Effect.gen(function* ending() {
    // A keeper placing the session does not wait for the suite's lock. Taking the record is a
    // compare-and-set: the save came first and the account stays, or it finds no account.
    if (!(yield* takeAccountIf(record, isStillOpen))) {
      return false;
    }
    const { account, service: suite } = record;
    // The suite's default goes with it, where the person had chosen it.
    yield* deleteAccount(record);
    const sites = yield* sitesOf(suite);
    // A save that had begun may have made the session's empty place already.
    yield* deleteLeftSessions(sites, account);
    yield* forgetInputs(record);
    yield* moveTold(suite, account);
    // web-sessions ends the wait and closes its tab.
    yield* forgetAtWebSessions(sites, account);
    yield* announceRemoved(suiteName(service), suite, account);
    return true;
  });

/** Has web-sessions end the sign-in, and what it said. */
const askToEnd = (site: string, account: string, signIn: string) =>
  call(
    webEndSignIn,
    { account, sign_in: signIn, site },
    // Connections waits a minute for this and the read after it.
    { timeout: "20 seconds" }
  ).pipe(
    Effect.map(({ ended }) => (ended ? "ended" : "left")),
    Effect.tapCause((cause) =>
      Effect.logWarning("web-sessions did not end a sign-in", cause)
    ),
    Effect.orElseSucceed(() => "unanswered")
  );

/**
 * Ends a sign-in of an account that stays. The suite's lock is held throughout, so no sign-in of it
 * starts on connect's page meanwhile. web-sessions' event, read before it answers, takes no such
 * lock, nor does a keeper that claims an account or saves its session.
 */
const endAlone = (record: AccountRecord, signIn: string) =>
  Effect.gen(function* ending() {
    // One from before it could end a sign-in: nothing changes.
    if (!(yield* servedByKeeper(webEndSignIn.id))) {
      return false;
    }
    const { account, service: suite } = record;
    const accountId = yield* accountIdOf(record);
    const sites = yield* sitesOf(suite);
    noteCancel(accountId, signIn, "asking");
    yield* Effect.gen(function* asking() {
      // The sign-in is on one of the suite's sites; the others know nothing of its id.
      const answers = yield* Effect.forEach(
        sites,
        (site) => askToEnd(site, account, signIn),
        { concurrency: "unbounded" }
      );
      if (answers.includes("ended")) {
        yield* endedByPerson(record, accountId, signIn);
      } else {
        const isUnknown = answers.includes("unanswered");
        noteCancel(accountId, signIn, isUnknown ? "unanswered" : undefined);
      }
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          noteCancel(accountId, signIn, "unanswered");
        })
      )
    );
    // What reads left alone meanwhile, and what became of a sign-in web-sessions said nothing of.
    yield* Effect.forEach(sites, readNow, { discard: true });
    return wasEnded(accountId, signIn);
  });

export const webCancelLive = implement(webCancelFn, (input) =>
  Effect.gen(function* webCancelHandler() {
    const log = yield* EvlogLogger;
    const { service, suite } = yield* suiteOfAccounts(input.service);
    log.set({ connect: { account: input.account, service: suite } });
    const at = yield* Clock.currentTimeMillis;
    const kept = Option.getOrUndefined(
      yield* storedAccount({ account: input.account, service: suite })
    );
    const isShown = (stored: AccountRecord) =>
      stored.web_open?.id === input.sign_in;
    let cancelled = false;
    if (kept !== undefined && isShown(kept)) {
      cancelled = yield* madeByOpen(kept, at)
        ? endWithAccount(
            kept,
            service,
            (stored) => madeByOpen(stored, at) && isShown(stored)
          )
        : endAlone(kept, input.sign_in);
    }
    log.set({ connect: { cancelled } });
    return { cancelled };
  }).pipe(changingAccount(input.service))
);
