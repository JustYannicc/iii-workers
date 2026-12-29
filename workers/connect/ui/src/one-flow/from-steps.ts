// A service whose own worker signs its accounts in, as the data the one flow draws, and where its
// sign-in stands. The rules go by what the row and the step say, never by which service it is.
import { isShared, withCalled } from "../called.ts";
import { reportIsOld } from "../look.ts";
import {
  isHeld,
  runs,
  signInOf,
  stepAccountTitle,
  stepCalled,
} from "../steps.ts";
import type { Phase, StepAccountRow, StepRow } from "../steps.ts";
import type { Mutable } from "../suites.ts";
import { withEnd } from "./ends.ts";
import type { Happened } from "./flow.ts";
import type { Account, Service } from "./service.ts";
import type { Status } from "./status.ts";
import { endedAs } from "./to-connect.ts";

/** Its service could not be reached when its worker looked: that says nothing against the account. */
const isAway = ({ reason_key: key }: StepAccountRow): boolean =>
  key === "steps.report.unavailable";

/** What was said of a service's accounts that did not go through, by account. */
export type Problems = Readonly<Record<string, string>>;

const NONE: Problems = {};

/** Why no sign-in can start now. */
const whyNotStart = (row: StepRow): string | undefined => {
  if (row.reach === "not_running") {
    return `${row.name} can't be signed in right now: it isn't running here.`;
  }
  return row.reach === "unknown"
    ? `Couldn't check whether ${row.name} can be signed in right now.`
    : row.unavailable;
};

/** Why no account can be added now. */
const whyBlocked = (row: StepRow): string | undefined =>
  whyNotStart(row) ??
  (row.accounts_kept === "one" && row.accounts.length > 0
    ? `${row.name} takes one account on this machine for now.`
    : undefined);

/**
 * Why an account cannot be signed in again now, if it cannot: a live login is never replaced, unless
 * its network said that it ends.
 */
const whyNotAgain = (
  row: StepRow,
  { ends, status }: StepAccountRow,
  busy: boolean
): string | undefined => {
  if (status === "connected" && ends?.open_app !== true) {
    return "It is signed in. To sign in as someone else, remove it first.";
  }
  return busy ? "Another sign-in is still open." : whyNotStart(row);
};

export const stepServiceFrom = (row: StepRow): Service => {
  const service: Mutable<Service> = {
    id: row.id,
    // Its worker says what to show and to ask, one step at a time: nothing is asked before.
    kind: "website",
    name: row.name,
    noDefault: true,
  };
  const blocked = whyBlocked(row);
  if (blocked !== undefined) {
    service.blocked = blocked;
  }
  if (row.note !== undefined) {
    service.note = row.note;
  }
  if (row.own_hosts !== undefined) {
    service.ownBrowser = row.own_hosts;
  }
  return service;
};

const statusOf = (
  row: StepRow,
  account: StepAccountRow,
  /** Why removing it did not go through. */
  kept: string | undefined,
  { missed = NONE, now }: Beside
): Status => {
  if (kept !== undefined) {
    return { fix: { does: "retry" }, said: kept, state: "error" };
  }
  // Signing in again would help neither. A connect from before kept the second as signed out.
  if (isHeld(account) || (isAway(account) && account.status !== "connected")) {
    const status: Mutable<Status> = {
      fix: { does: "check" },
      said: account.reason ?? `${row.name} did not answer.`,
      state: "error",
    };
    if (missed[account.account] === (account.checked_at ?? "")) {
      status.unanswered = true;
    }
    return status;
  }
  if (account.status !== "connected") {
    return { fix: { does: "sign-in" }, state: "needs_sign_in" };
  }
  // Only its running worker vouches for it.
  if (!runs(row)) {
    return {
      fix: { does: "check" },
      said:
        row.reach === "unknown"
          ? `Couldn't check ${row.name} just now.`
          : `${row.name} isn't running on this machine right now.`,
      state: "error",
    };
  }
  const { checked_at: last } = account;
  const status: Mutable<Status> = { state: "connected" };
  if (last !== undefined) {
    status.workedAt = Date.parse(last);
  }
  // An old report says that nobody answered lately, never that the account stopped working.
  if (
    isAway(account) ||
    missed[account.account] === (last ?? "") ||
    reportIsOld(last, now)
  ) {
    status.unanswered = true;
  }
  return status;
};

/** What the page holds of a service's accounts beside the list. */
export interface Beside {
  /** Whether one of its sign-ins goes on: another has to wait for it. */
  readonly busy?: boolean;
  /** Why a removal did not go through. */
  readonly kept?: Problems;
  /** The one linked again on this page while its phone still listed the link before. */
  readonly linkedAgain?: string | undefined;
  /** The console is on a stream or a shared screen. */
  readonly live?: boolean;
  /** By account, the time of its last check when one asked for since got no answer. */
  readonly missed?: Problems;
  readonly now: number;
  /** Why a new name was not kept. */
  readonly renaming?: Problems;
}

export const stepAccountsFrom = (
  row: StepRow,
  beside: Beside
): readonly Account[] => {
  const {
    busy = false,
    kept = NONE,
    linkedAgain,
    live = false,
    renaming = NONE,
  } = beside;
  return row.accounts.map((each) => {
    const { who = "" } = stepAccountTitle(each, row.name);
    const called = stepCalled(row, each, live);
    const status = statusOf(row, each, kept[each.account], beside);
    const about = [
      // Everywhere else it stands beside the name already, and no login does where an email or a phone
      // number is known, be it the name the person gave it.
      !live || who === "" || called.details.length > 0 ? undefined : who,
      status.state === "needs_sign_in" ? each.reason : undefined,
      renaming[each.account],
      each.account === linkedAgain &&
      each.ends === undefined &&
      status.state === "connected"
        ? "You can remove the old entry under Linked devices on your phone."
        : undefined,
    ].filter((line) => line !== undefined);
    const why = whyNotAgain(row, each, busy);
    const account: Mutable<Account> = {
      about,
      cannot: why === undefined ? [] : ["again"],
      id: each.account,
      name: called.tag,
      status,
      ...withCalled(called),
    };
    if (isShared(called)) {
      account.nameless = true;
    }
    if (why !== undefined) {
      account.whyNot = { again: why };
    }
    if (status.state === "connected") {
      account.checks = true;
    }
    return withEnd(account, each.ends, row.name);
  });
};

/** What the page knows of a sign-in its dialog started. */
export interface StepStanding {
  readonly accounts: readonly Account[];
  readonly before: ReadonlySet<string>;
  readonly own: string | undefined;
  readonly phase: Phase;
  /** Whether the list is being read now. */
  readonly reading: boolean;
  readonly service: string;
}

/** Whether a sign-in waits for the person, or for the service's next step. */
export const waits = (phase: Phase): boolean =>
  phase.kind !== "away" &&
  (phase.kind === "asking" || signInOf(phase) !== undefined);

/**
 * What happened to it: where its step is, and once no step is left, its account as the list shows
 * it. Nothing at all when it ended with no account, as one stopped on another page does.
 */
export const stepStanding = ({
  accounts,
  before,
  own,
  phase,
  reading,
  service,
}: StepStanding): Happened | undefined => {
  if (waits(phase)) {
    return { type: "started" };
  }
  if (
    phase.kind === "stopped" ||
    phase.kind === "elsewhere" ||
    phase.kind === "away"
  ) {
    return { said: phase.why, type: "stopped" };
  }
  if (reading) {
    return { type: "checking" };
  }
  const mine = accounts.find(({ id }) =>
    own === undefined ? !before.has(id) : id === own
  );
  return mine === undefined ? undefined : endedAs(service, mine);
};
