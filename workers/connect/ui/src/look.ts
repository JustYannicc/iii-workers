// How a row looks, from what suitesOf hands the page: the status a suite's or an account's row
// shows, which tab a suite is under, and a worker's name as a person reads it. Plain data, so its
// tests need no browser; nothing here decides what connect does.
import type { ConnectionStatus } from "console-blocks/blocks/settings";
import { serviceOf } from "service-logos";

import type { AccountRow, SuiteRow } from "./suites.ts";

/** Quiet text under a row: what it needs next, where a thing comes from. */
export const QUIET = "text-muted-foreground text-sm text-pretty";

/** A row's status, with the words shown in place of the status's own when it has them. */
export interface Look {
  readonly status: ConnectionStatus;
  readonly label?: string;
}

const NEEDS_SIGN_IN: Look = { label: "Needs sign-in", status: "error" };

export const accountLook = (row: AccountRow): Look =>
  row.needsPerson ? NEEDS_SIGN_IN : { status: "connected" };

/** A suite's status: what it waits for first, then whether an account needs the person. */
export const suiteLook = (suite: SuiteRow): Look => {
  if (suite.notYet !== undefined) {
    return { label: "Not connectable yet", status: "disconnected" };
  }
  if (suite.needsApp !== undefined) {
    return { label: "Needs an app", status: "error" };
  }
  if (suite.accounts.some((row) => row.needsPerson)) {
    return NEEDS_SIGN_IN;
  }
  return suite.accounts.length > 0
    ? { status: "connected" }
    : { status: "disconnected" };
};

/** Whether a suite needs the person before it works: an app to give, or an account to sign in. */
export const needsAttention = (suite: SuiteRow): boolean =>
  suiteLook(suite).status === "error";

/** The page's tabs, each with the suites under it. */
export type Tab = "all" | "connected" | "available";

export const suitesUnder = (
  suites: readonly SuiteRow[],
  tab: Tab
): readonly SuiteRow[] => {
  if (tab === "connected") {
    return suites.filter((suite) => suite.accounts.length > 0);
  }
  if (tab === "available") {
    return suites.filter(
      (suite) => suite.accounts.length === 0 && suite.notYet === undefined
    );
  }
  return suites;
};

/** The suite's services an account has on, matched by the names suitesOf gives for them. */
export const servicesOn = (
  suite: SuiteRow,
  row: AccountRow
): readonly { readonly id: string; readonly name: string }[] =>
  suite.services.filter((service) => row.on.includes(service.name));

/** A worker as a person reads it: its service's name when it is a service, else its own name. */
export const workerName = (worker: string): string =>
  serviceOf(worker)?.title ?? worker;
