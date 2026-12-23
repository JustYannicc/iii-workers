// Where a sign-in click opens: in iii's browser, where connect says the suite's consent page can
// open there (canSignInHere) and the click is a sign-in it can take; else in a new tab of the
// person's own browser, as before. The page decides in the click and startSignIn goes where it
// chose, so a tab is opened within the gesture and none for a sign-in that goes to iii's browser.
// The rows read the same answer to draw the new-tab mark only where a tab opens.
import { createContext } from "react";

import { signInHereOf, webSignInOf } from "./sign-in-tab.ts";
import type { HereReadiness } from "./state.ts";
import type { Action, SuiteRow } from "./suites.ts";

/** Whether each suite's sign-in can open in iii's browser, as connect last answered. */
export type Readiness = ReadonlyMap<string, HereReadiness>;

/** What a click asks for: iii's browser where it can (`here`), a private tab there, or a new tab. */
export type SignInWay = "here" | "private" | "tab";

/** Before connect answered, no suite is ready, and every sign-in opens a tab as before. */
export const NO_READINESS: Readiness = new Map();

/** The page's last answer, for the rows. */
export const ReadinessContext = createContext<Readiness>(NO_READINESS);

/** Whether a suite's sign-in can open in iii's browser now. */
const readyHere = (readiness: Readiness, suite: SuiteRow): boolean =>
  readiness.get(suite.id)?.ready === true;

/** What startSignIn is told of the person's choice: nothing for a new tab. */
export const inBrowserOf = (
  way: SignInWay
): { readonly private: boolean } | undefined =>
  way === "tab" ? undefined : { private: way === "private" };

/** Whether this click of the suite's opens in iii's browser, asked as `way`. */
export const goesHere = (
  readiness: Readiness,
  suite: SuiteRow,
  action: Action,
  way: SignInWay
): boolean =>
  way !== "tab" &&
  // A key's row takes the key in the row: nothing of it signs in anywhere.
  suite.takes !== "key" &&
  webSignInOf(suite, action) === undefined &&
  signInHereOf(action, readyHere(readiness, suite), way === "private") !==
    undefined;

/** Whether this click opens a tab of the person's own: not iii's browser, its panel or a code here. */
export const opensTab = (
  readiness: Readiness,
  suite: SuiteRow,
  action: Action,
  way: SignInWay = "here"
): boolean =>
  suite.byCode !== true &&
  webSignInOf(suite, action) === undefined &&
  !goesHere(readiness, suite, action, way);

/** What a suite's row says of iii's browser, under its button and beside its problem. */
export interface HereNotes {
  /** Why its sign-in cannot open in iii's browser now, said once: not again as its problem. */
  readonly why: string | undefined;
  /** The sign-in to open in a new tab instead, after one in iii's browser was refused or ran out. */
  readonly instead: Action | undefined;
}

/**
 * A sign-in to start again later, without what the person confirmed on the checklist: where it
 * goes may have changed since, so it is asked about again.
 */
const asksAgain = (action: Action): Action => {
  if (action.confirmed !== true) {
    return action;
  }
  const { confirmed: _confirmed, first: _first, ...again } = action;
  return again;
};

export const hereNotes = (
  readiness: Readiness,
  suite: SuiteRow,
  problem: string | null,
  clickedHere: Action | undefined,
  /** Whether its last sign-in in iii's browser was refused or ran out (state.ts hereFallback). */
  fallen: boolean
): HereNotes => {
  const why = readiness.get(suite.id)?.why;
  // Nothing where the row offers no sign-in at all, or shows its code itself, nor once an account
  // is there: it signed in that way.
  const signsIn =
    suite.accounts.length === 0 &&
    suite.byCode !== true &&
    suite.notYet === undefined &&
    suite.needsApp === undefined &&
    suite.cannotStart === undefined;
  return {
    instead:
      fallen && clickedHere !== undefined ? asksAgain(clickedHere) : undefined,
    why: signsIn && why !== problem ? why : undefined,
  };
};

/** Each suite's last sign-in click that went to iii's browser, after this click (`here` or not). */
export const afterClick = (
  earlier: Readonly<Record<string, Action>>,
  suite: SuiteRow,
  here: Action | undefined
): Readonly<Record<string, Action>> => {
  if (earlier[suite.id] === here) {
    return earlier;
  }
  const { [suite.id]: _replaced, ...others } = earlier;
  return here === undefined ? others : { ...others, [suite.id]: here };
};
