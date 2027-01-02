// What the page does with an account besides signing it in: rename it, make it the default, choose
// what it may do, check it, remove it. Each is a function only this page may call.
import type { chooseAgentsWay } from "../../src/contracts.ts";
import { isOwnLabel } from "../../src/own-label.ts";
import { accountTitle, calledIn } from "./look.ts";
import { isMadeFrom } from "./personal.ts";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";
import type { Waiting } from "./waiting.ts";

export interface UsesChange {
  readonly leftOut: readonly string[] | undefined;
  readonly way:
    | Omit<typeof chooseAgentsWay.input.Type, "account" | "service">
    | undefined;
}

/** Each takes the account's row: connect's name for it is sent, its identity named. */
export interface Manage {
  readonly makeDefault: (suite: SuiteRow, row: AccountRow) => void;
  readonly rename: (suite: SuiteRow, row: AccountRow, given: string) => void;
  /** Takes the name the person gave it off: it goes by its email again, or whatever else it has. */
  readonly unname: (suite: SuiteRow, row: AccountRow) => void;
  readonly saveUses: (
    suite: SuiteRow,
    row: AccountRow,
    change: UsesChange
  ) => Promise<{
    readonly saved: boolean;
    readonly remaining: string | undefined;
  }>;
  readonly remove: (suite: SuiteRow, row: AccountRow) => void;
  /** Ends an open website sign-in, and the account with it only where that sign-in made it. */
  readonly cancelSignIn: (
    suite: SuiteRow,
    /** Its account, once the lists have it. */
    row: AccountRow | undefined,
    /** This page's own wait for it. */
    wait: Waiting | undefined
  ) => void;
  /** Deletes one saved input; settles once connect has answered, with why when it stayed. */
  readonly deleteInput: (
    suite: SuiteRow,
    row: AccountRow,
    input: InputRow
  ) => Promise<string | undefined>;
  /** The person says the open website sign-in is done; settles when connect has answered. */
  readonly finishSignIn: (suite: SuiteRow, row: AccountRow) => Promise<void>;
  /** Shows a tab of iii's browser beside the page; none on a console without panels. */
  readonly openTab?: ((tab: string) => void) | undefined;
  /** Checks a web account's unconfirmed sign-in again; its row says what came of it. */
  readonly checkAgain: (suite: SuiteRow, row: AccountRow) => void;
  readonly discard: (suite: SuiteRow, row: AccountRow) => Promise<void>;
}

/** Why a new name for an account cannot be used, if it cannot. */
export const whyNotRename = (
  suite: SuiteRow,
  renamed: AccountRow,
  to: string
) => {
  const from = renamed.account;
  if (to === "") {
    return "Give it a name, such as work or personal.";
  }
  if (to === (renamed.title ?? from)) {
    return "It has that name already.";
  }
  // Its own fixed name takes the name it was given off again, one of connect's own too.
  if (to !== from && isOwnLabel(to)) {
    return "Pick a name that tells it apart, such as work or personal.";
  }
  const other = suite.accounts.find(
    (row) =>
      row.account !== from &&
      (row.account === to || accountTitle(row).title === to)
  );
  if (other === undefined) {
    return null;
  }
  // An email typed as a name is ada-example-com by now: it's said as the other's row says it, and on
  // a shared screen so is every name that is covered there.
  const { made, tag } = calledIn(suite, other);
  const called =
    isMadeFrom(to, other.email ?? "") || made?.includes(to) === true ? tag : to;
  return `${suite.name} has an account called ${called} already.`;
};
