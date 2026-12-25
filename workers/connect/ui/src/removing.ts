// Which accounts are being removed: those whose removal this page asked for, and those connect says
// are going, asked for in another window or before the page was opened again. Plain data.
import type { SuiteRow } from "./suites.ts";

/** An account whose removal this page asked for. One that is gone stays marked: it never comes back. */
export interface Removing {
  /** connect's name for it. */
  readonly account: string;
  /** What tells it from one connected later under the same name. */
  readonly connectedAt: string;
  /** Its suite's id. */
  readonly suite: string;
}

/** The names of a suite's accounts that are being removed now. */
export const removingIn = (
  { accounts, id }: SuiteRow,
  marked: readonly Removing[]
): readonly string[] =>
  accounts.flatMap(({ account, connectedAt, removing }) =>
    removing === true ||
    marked.some(
      (each) =>
        each.suite === id &&
        each.account === account &&
        each.connectedAt === connectedAt
    )
      ? [account]
      : []
  );
