// Cancel on a web account's first sign-in, from its row on connect's page. The page cannot know
// whether the sign-in finished as the person pressed it, so connect decides, on the stored record:
// the account goes only while the very sign-in that made it is open and no session was ever placed
// for it. One that was here before stays, whatever became of its sign-ins.
import { Clock, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  deleteAccount,
  storedAccount,
  suiteName,
  suiteOfAccounts,
  takeAccountIf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { webCancelFn } from "./contracts.ts";
import { announceRemoved } from "./functions.ts";
import { forgetInputs } from "./inputs.ts";
import { moveTold } from "./notices.ts";
import { changingAccount } from "./web-links.ts";
import { madeByOpen } from "./web-open.ts";
import {
  deleteLeftSessions,
  forgetAtWebSessions,
  sitesOf,
} from "./web-session-custody.ts";

export const webCancelLive = implement(webCancelFn, (input) =>
  Effect.gen(function* webCancelHandler() {
    const log = yield* EvlogLogger;
    const { service, suite } = yield* suiteOfAccounts(input.service);
    log.set({ connect: { account: input.account, service: suite } });
    const at = yield* Clock.currentTimeMillis;
    const isStillOpen = (stored: AccountRecord) =>
      madeByOpen(stored, at) && stored.web_open?.id === input.sign_in;
    const kept = yield* storedAccount({
      account: input.account,
      service: suite,
    });
    // A keeper placing the session does not wait for the suite's lock. Taking the record is a
    // compare-and-set: the save came first and the account stays, or it finds no account.
    if (
      Option.isNone(kept) ||
      !(yield* takeAccountIf(kept.value, isStillOpen))
    ) {
      log.set({ connect: { cancelled: false } });
      return { cancelled: false };
    }
    const record = kept.value;
    // The suite's default goes with it, where the person had chosen it.
    yield* deleteAccount(record);
    const sites = yield* sitesOf(suite);
    // A save that had begun may have made the session's empty place already.
    yield* deleteLeftSessions(sites, record.account);
    yield* forgetInputs(record);
    yield* moveTold(suite, record.account);
    // web-sessions ends the wait and closes its tab.
    yield* forgetAtWebSessions(sites, record.account);
    yield* announceRemoved(suiteName(service), suite, record.account);
    log.set({ connect: { cancelled: true } });
    return { cancelled: true };
  }).pipe(changingAccount(input.service))
);
