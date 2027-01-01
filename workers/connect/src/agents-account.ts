// An account's sign-in for agents: a record of its own in the suite kept apart for it, which belongs
// to one ordinary account by that account's id and goes with it. It is never found by a name, never
// made from what the token store holds, and nothing is called with it once its account is gone.
import { Effect, Option } from "effect";

import {
  accountsOf,
  deleteAccount,
  everyAccountOf,
  onOf,
  samePerson,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsSuiteOf, appSuite, isForAgents } from "./apart.ts";
import { oneInApp } from "./app-lock.ts";
import { Credentials } from "./credentials.ts";
import { forgetTold } from "./notices.ts";
import { rereadPages } from "./pages-reread.ts";
import { ToolWaiting } from "./tool-waiting.ts";

/** Whether a sign-in for agents belongs to an account: made with it, and still the same person's. */
export const belongsTo = (
  agents: AccountRecord,
  account: AccountRecord
): boolean =>
  agents.with_account !== undefined &&
  agents.with_account === account.account_id &&
  appSuite(agents.service) === account.service &&
  samePerson(agents, account);

/** The sign-in for agents an account has, as it is stored now. */
export const agentsSignInOf = Effect.fnUntraced(function* agentsSignInOf(
  account: AccountRecord
) {
  const suite = agentsSuiteOf(account.service);
  return suite === undefined
    ? undefined
    : (yield* accountsOf(suite)).find((agents) => belongsTo(agents, account));
});

/** The account a sign-in for agents belongs to, as it is stored now. */
export const accountOfAgents = Effect.fnUntraced(function* accountOfAgents(
  agents: AccountRecord
) {
  return (yield* accountsOf(appSuite(agents.service))).find((account) =>
    belongsTo(agents, account)
  );
});

/**
 * Ends a sign-in for agents here, for whoever holds the app's lock. It covers nothing from the first
 * write on; its record goes last, once its token is gone, so a token store that is away leaves
 * something the next check finds and ends. Nothing is asked of the provider: whether that would end
 * the account's own sign-in in the same project is not known.
 */
export const dropAgents = Effect.fnUntraced(function* dropAgents(
  agents: AccountRecord
) {
  yield* (yield* ToolWaiting).forget(agents.with_account);
  yield* updateAccount(agents, ({ tools_for: _covered, ...current }) => ({
    ...current,
    on: {},
  }));
  const gone = yield* (yield* Credentials)
    .forget(agents.service, agents.account, agents.account_id)
    .pipe(
      Effect.as(true),
      Effect.catchTag("ServiceUnavailable", ({ reason }) =>
        Effect.logWarning(
          `a sign-in for agents was not deleted yet, the next check does: ${reason}`
        ).pipe(Effect.as(false))
      )
    );
  if (gone) {
    yield* deleteAccount(agents);
    yield* forgetTold(agents.service, agents.account);
  }
  yield* rereadPages;
});

/**
 * Ends the sign-in for agents of an account that was just removed. Its second page may still be
 * open: a sign-in saves under the app's lock and only while its account is there, so one that saved
 * before this is found here, and one that comes after saves nothing.
 */
export const dropAgentsOf = Effect.fnUntraced(function* dropAgentsOf(
  account: AccountRecord
) {
  const suite = agentsSuiteOf(account.service);
  if (suite === undefined) {
    return;
  }
  yield* Effect.gen(function* dropping() {
    for (const agents of yield* accountsOf(suite)) {
      if (belongsTo(agents, account)) {
        yield* dropAgents(agents);
      }
    }
  }).pipe(oneInApp(suite));
});

/** Whether a sign-in for agents is left over: its account is gone, or ending it did not finish. */
const isLeft = (agents: AccountRecord, accounts: readonly AccountRecord[]) =>
  Object.keys(onOf(agents)).length === 0 ||
  !accounts.some((account) => belongsTo(agents, account));

/** Ends what a removal could not, each round of checks. */
export const sweepAgents = Effect.gen(function* sweepAgents() {
  const suites = new Set(
    (yield* accountsOf()).flatMap(({ service }) =>
      isForAgents(service) ? [service] : []
    )
  );
  for (const suite of suites) {
    yield* Effect.gen(function* sweeping() {
      // While one of its accounts does not read, nobody can say that one is gone.
      const accounts = yield* everyAccountOf(appSuite(suite));
      if (Option.isNone(accounts)) {
        return;
      }
      for (const agents of yield* accountsOf(suite)) {
        if (isLeft(agents, accounts.value)) {
          yield* dropAgents(agents);
        }
      }
    }).pipe(oneInApp(suite));
  }
});
