// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts), typed failures included,
// and waits up to two minutes: the first listing reads every account's roles, and a check makes
// several requests to AWS's MCP server.
import * as Atom from "effect/reactivity/Atom";
import { changes, consoleRuntime } from "iii-effect-ui";
import { call } from "iii-effect/client";
import type { FunctionSpec } from "iii-effect/contract";

import {
  checkAccess,
  listAccounts,
  onAccountsChanged,
  refreshAccounts,
  setDefault,
  setProduction,
} from "../../src/contracts.ts";

const TIMEOUT = "2 minutes";

/** Calling a function as an atom, as iii-effect-ui's `action`, with the page's wait. */
const timedAction = <I, O, E>(contract: FunctionSpec<I, O, E>) =>
  consoleRuntime.fn<I>()((input) =>
    call(contract, input, { timeout: TIMEOUT })
  );

/** What the listing is read again on: anything that changes it, wherever it ran. */
const listingChanged = consoleRuntime.atom(
  changes([
    refreshAccounts,
    setDefault,
    setProduction,
    onAccountsChanged,
    "aws::accounts::check",
  ])
);

/**
 * The sign-in's accounts, roles, marks and default. Read again whenever they may have changed:
 * a refresh, the scheduled check, a role a call found changed, a change of the default or a mark.
 */
export const accounts = consoleRuntime.atom((get) => {
  get(listingChanged);
  return call(listAccounts, {}, { timeout: TIMEOUT });
});

/** Read the accounts and roles again from AWS. */
export const refreshNow = timedAction(refreshAccounts);

/** Save or clear the default account and role. */
export const saveDefault = timedAction(setDefault);

/** Mark an account as production or not. */
export const markProduction = timedAction(setProduction);

/** One read as exactly an account and role, one per account, so each row keeps its own answer. */
export const checkRole = Atom.family((_accountId: string) =>
  timedAction(checkAccess)
);
