import type { Called } from "./called.ts";
// Every account on the page as the list at its top takes it (ends-words.ts), whichever way it signs
// in, each with the row it came from, so that a press there does what that row does. Plain data: it
// reads nothing, and names no service.
import { namesIn } from "./choices.ts";
import { cantCheck } from "./declared.ts";
import { endsLines } from "./ends-words.ts";
import type { EndsAccount, Wants } from "./ends-words.ts";
import { accountTitle, calledIn, secretPlace } from "./look.ts";
import {
  actsOn,
  chosenTitle,
  finishedSignIn,
  mcpCalled,
  needsSignIn,
} from "./mcp-accounts.ts";
import type { McpAccountRow, McpRow, McpServiceShown } from "./mcp-accounts.ts";
import { statusFrom } from "./one-flow/account-status.ts";
import { FIX_WORDS } from "./one-flow/status.ts";
import { removingIn } from "./removing.ts";
import type { Removing } from "./removing.ts";
import type { ServiceRow } from "./service-list.ts";
import { IDLE, inProgress, stepCalled } from "./steps.ts";
import type { Phase, StepAccountRow, StepRow } from "./steps.ts";
import type { Account, AccountRow, Mutable, SuiteRow } from "./suites.ts";
import type { Waiting } from "./waiting.ts";

/** An account for the list, and the row that signs it in again. */
export type ListedEnd = { readonly shown: EndsAccount } & (
  | {
      readonly from: "suite";
      readonly suite: SuiteRow;
      readonly row: AccountRow;
      /** A sign-in of the suite is being checked: its rows start no other meanwhile. */
      readonly checking: boolean;
      /** Its button opens the form of its OAuth app, which its row's own does not. */
      readonly opensForm: boolean;
    }
  | {
      readonly from: "step";
      readonly step: StepRow;
      readonly account: StepAccountRow;
    }
  | {
      readonly from: "mcp";
      readonly service: McpServiceShown;
      readonly row: McpRow;
      readonly account: McpAccountRow;
    }
);

/** Tells the page's accounts apart: the id of its row's service, and its stored name. */
export const endKey = ({
  account,
  service,
}: Pick<EndsAccount, "account" | "service">): string =>
  JSON.stringify([service, account]);

const waysOf = (suite: SuiteRow) => [suite, ...(suite.otherWays ?? [])];

/** Whether a row of the list is the one a service's accounts are on. */
export const holdsService = (row: ServiceRow, service: string): boolean =>
  row.suites.some((suite) => waysOf(suite).some(({ id }) => id === service)) ||
  row.steps.some(({ id }) => id === service) ||
  row.mcp.some(({ id }) => id === service);

/** Whether nothing the person does for an account helps while its service or this server is so. */
const isStuck = (suite: SuiteRow, row: AccountRow): boolean =>
  row.siteBlocked === true ||
  row.renewalBlocked === true ||
  suite.notYet !== undefined ||
  cantCheck(suite, row);

const apisWanted = ({
  names,
  url,
}: NonNullable<AccountRow["apisOff"]>): Wants => {
  const wants = {
    names: namesIn(names),
    one: names.length === 1,
    what: "apis",
  } as const;
  return url === undefined
    ? wants
    : { ...wants, at: { button: FIX_WORDS["switch-on"], url } };
};

/**
 * What an account needs that no new sign-in gives it. One that still works while its app's secret is
 * gone is listed too: nothing but the secret renews it, so it stops by itself.
 */
const wantsOf = (suite: SuiteRow, row: AccountRow): Wants | undefined => {
  // Also while it works and ends soon: no sign-in of it starts either way.
  if (
    row.untied !== undefined &&
    (row.needsPerson || row.ends?.soon === true)
  ) {
    return { said: row.untied, what: "untied" };
  }
  const place = secretPlace(suite, row);
  if (place === undefined) {
    if (row.proof === "unpaid" && !row.needsPerson && !isStuck(suite, row)) {
      return { what: "payment" };
    }
    if (
      row.partEnded !== undefined &&
      statusFrom(suite, row).fix?.does === "part"
    ) {
      return { said: row.partEnded.said, what: "part" };
    }
    // Where its row says something else first, that is what to do, not this.
    return row.apisOff !== undefined && statusFrom(suite, row).apis === true
      ? apisWanted(row.apisOff)
      : undefined;
  }
  const wants: Mutable<Extract<Wants, { what: "secret" }>> = {
    give:
      place.at === "apps" ? { on: place.of } : { button: FIX_WORDS[place.at] },
    what: "secret",
  };
  // As its row says it: one that waits for something else as well is an error there.
  if (
    row.copyMissing !== true &&
    row.useChecking !== true &&
    statusFrom(suite, row).state === "connected"
  ) {
    wants.works = true;
  }
  return wants;
};

/** Whether the list opens the app's form itself: the row's own button asks for something else. */
const opensForm = (suite: SuiteRow, row: AccountRow): boolean =>
  secretPlace(suite, row)?.at === "app" &&
  statusFrom(suite, row).fix?.does !== "app";

/**
 * What the list calls an account: what its row does. Live its name where that can be read, else what
 * stands for it.
 */
const titled = (
  called: Called,
  live: boolean,
  name = called.tag
): Pick<EndsAccount, "beside" | "covered" | "made" | "title"> => {
  if (!live) {
    return { beside: called, title: called.tag };
  }
  const made = called.made === undefined ? {} : { made: true as const };
  return called.hidden === true
    ? { ...made, covered: called, title: called.tag }
    : { ...made, title: name };
};

const ofSuite = (
  suite: SuiteRow,
  accounts: readonly Account[],
  waiting: readonly Waiting[],
  removing: readonly Removing[]
): readonly ListedEnd[] => {
  const waits = waiting.filter((wait) => wait.suite === suite.id);
  const checking = waits.some((wait) => wait.checking === true);
  const going = removingIn(suite, removing);
  return suite.accounts.map((row) => ({
    checking,
    from: "suite",
    opensForm: opensForm(suite, row),
    row,
    shown: {
      account: row.account,
      ends: accounts.find(
        (each) => each.service === suite.id && each.account === row.account
      )?.ends,
      how: suite.keyHere === undefined ? "sign_in" : "key",
      named: row.named || row.title !== undefined,
      // Signing in again helps neither where the site blocks this server nor where nobody can
      // sign in yet.
      needsPerson:
        row.needsPerson &&
        row.siteBlocked !== true &&
        row.renewalBlocked !== true &&
        suite.notYet === undefined,
      service: suite.id,
      serviceName: suite.name,
      // Nothing to press while a sign-in is being checked: another would take its place.
      signingIn:
        row.openSignIn !== undefined ||
        row.kept?.checking === true ||
        waits.some((wait) => wait.account === row.account),
      // Nothing is asked of the person for an account they are removing.
      leaving: going.includes(row.account),
      ...titled(
        calledIn(suite, row),
        suite.live === true,
        accountTitle(row).title
      ),
      wants: wantsOf(suite, row),
    },
    suite,
  }));
};

const ofStep = (
  step: StepRow,
  phase: Phase,
  live: boolean
): readonly ListedEnd[] =>
  step.accounts.map((account) => ({
    account,
    from: "step",
    shown: {
      account: account.account,
      ends: account.ends,
      // connect says only of an account its phone keeps that it was linked there. Any other may
      // have signed in on a website, and signing in again is true of them all.
      how: account.ends?.open_app === true ? "link" : "sign_in",
      named: account.title !== undefined,
      needsPerson: account.status === "needs_sign_in",
      service: step.id,
      serviceName: step.name,
      signingIn:
        inProgress(phase) &&
        "account" in phase &&
        phase.account === account.account,
      ...titled(stepCalled(step, account, live), live),
    },
    step,
  }));

/** Only the accounts connect keeps: one set up outside this page is not renewed from it. */
const ofMcp = (
  service: McpServiceShown,
  waiting: readonly Waiting[],
  live: boolean
): readonly ListedEnd[] => {
  const { row } = service;
  if (row === undefined) {
    return [];
  }
  const wait = waiting.find((each) => each.suite === service.id)?.mcp;
  return row.accounts.filter(actsOn).map((account) => ({
    account,
    from: "mcp",
    row,
    service,
    shown: {
      account: account.label,
      how: "sign_in",
      named: chosenTitle(account) !== "",
      needsPerson: service.notYet === undefined && needsSignIn(account),
      service: service.id,
      serviceName: service.name,
      signingIn:
        wait?.server === account.server && !finishedSignIn(wait, account),
      ...titled(
        mcpCalled(service.name, row.accounts, account.label, live),
        live
      ),
    },
  }));
};

const NONE: readonly Removing[] = [];

/** Every account of the page's rows. When one ends is in connect's own list of the accounts. */
export const listedEnds = (
  rows: readonly ServiceRow[],
  {
    accounts,
    live = false,
    phases,
    removing = NONE,
    waiting,
  }: {
    readonly accounts: readonly Account[];
    /** The console is on a stream or a shared screen. */
    readonly live?: boolean;
    readonly phases: Readonly<Record<string, Phase>>;
    /** Those the person is removing now. */
    readonly removing?: readonly Removing[];
    readonly waiting: readonly Waiting[];
  }
): readonly ListedEnd[] =>
  rows.flatMap((row) => [
    ...row.suites
      .flatMap(waysOf)
      .flatMap((suite) => ofSuite(suite, accounts, waiting, removing)),
    ...row.steps.flatMap((step) => ofStep(step, phases[step.id] ?? IDLE, live)),
    ...row.mcp.flatMap((service) => ofMcp(service, waiting, live)),
  ]);

/** Those with something for their person to do, one whose sign-in is open now among them. */
export const askingOf = <Listed extends Pick<ListedEnd, "shown">>(
  all: readonly Listed[]
): readonly Listed[] => {
  const asking = new Set(
    endsLines(all.map(({ shown }) => ({ ...shown, signingIn: false })))
      .flatMap(({ account, cures = [] }) => [account, ...cures])
      .map(endKey)
  );
  return all.filter(({ shown }) => asking.has(endKey(shown)));
};
