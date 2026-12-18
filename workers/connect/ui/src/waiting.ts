// Sign-ins started from the page and not yet finished. The sign-in runs in its own tab, on
// connect's published page, or for a web account in iii's Browser panel, where the person presses
// Continue on the row once signed in; when it finishes (an account connected, a key linked, or one left
// needing a person) connect raises connect::accounts::on-changed with the suite and the account.
// That event, and nothing else (a renewal raises none), ends the wait.
import type { AccountEvent } from "../../src/contracts.ts";
import type { Action } from "./suites.ts";

export interface Waiting {
  readonly suite: string;
  readonly name: string;
  /** The account the sign-in is for, once known; any account of the suite until then. */
  readonly account?: string;
  /**
   * For a web account signing in in iii's Browser panel: the service Continue is pressed for
   * (connect::accounts::web-continue), with the account.
   */
  readonly inBrowser?: { readonly service: string };
}

export const startWaiting = (
  waiting: readonly Waiting[],
  entry: Waiting
): readonly Waiting[] => [
  ...waiting.filter((each) => each.suite !== entry.suite),
  entry,
];

export const stopWaiting = (
  waiting: readonly Waiting[],
  suite: string
): readonly Waiting[] => waiting.filter((each) => each.suite !== suite);

/** The account a wait is for, now that connect has made the link. */
export const nameWaiting = (
  waiting: readonly Waiting[],
  suite: string,
  account: string
): readonly Waiting[] =>
  waiting.map((each) =>
    each.suite === suite && each.account === undefined
      ? { ...each, account }
      : each
  );

// An account named: its sign-in finishing either way. None named yet (a key or a site the page
// asks for): an account of the suite connecting, never a scheduled check finding one broken.
const matches = (entry: Waiting, event: AccountEvent) =>
  event.service === entry.suite &&
  (entry.account === undefined
    ? event.status === "connected"
    : entry.account === event.account && event.status !== "removed");

/** A web account's sign-in waiting in iii's Browser panel: its account, and Continue's service. */
export const inBrowserWaiting = (
  waiting: readonly Waiting[],
  suite: string,
  account: string,
  service: string
): readonly Waiting[] =>
  waiting.map((each) =>
    each.suite === suite ? { ...each, account, inBrowser: { service } } : each
  );

/** What an event ends, and the sentence to announce for each wait it ends. */
export const settle = (
  waiting: readonly Waiting[],
  event: AccountEvent
): {
  readonly left: readonly Waiting[];
  readonly done: readonly string[];
} => {
  const over = waiting.filter((each) => matches(each, event));
  return {
    done: over.map((each) =>
      event.status === "connected"
        ? `${each.name}: ${event.account} is connected.`
        : `${each.name}: ${event.account} still needs a sign-in. ${event.message}`
    ),
    left: waiting.filter((each) => !over.includes(each)),
  };
};

/** The page's waits, and the last sentence it has to say about them. */
export interface WaitState {
  readonly waiting: readonly Waiting[];
  readonly said: { readonly seq: number; readonly text: string } | null;
}

export type WaitAction =
  | { readonly type: "start"; readonly entry: Waiting }
  | { readonly type: "name"; readonly suite: string; readonly account: string }
  | {
      readonly type: "in-browser";
      readonly suite: string;
      readonly account: string;
      readonly service: string;
    }
  | { readonly type: "stop"; readonly suite: string }
  | { readonly type: "event"; readonly event: AccountEvent };

export const noWaits: WaitState = { said: null, waiting: [] };

/** Every change to the waits in one place, so no event is lost between two renders. */
export const waits = (state: WaitState, action: WaitAction): WaitState => {
  switch (action.type) {
    case "start": {
      return { ...state, waiting: startWaiting(state.waiting, action.entry) };
    }
    case "name": {
      return {
        ...state,
        waiting: nameWaiting(state.waiting, action.suite, action.account),
      };
    }
    case "in-browser": {
      return {
        ...state,
        waiting: inBrowserWaiting(
          state.waiting,
          action.suite,
          action.account,
          action.service
        ),
      };
    }
    case "stop": {
      return { ...state, waiting: stopWaiting(state.waiting, action.suite) };
    }
    case "event": {
      const { done, left } = settle(state.waiting, action.event);
      return done.length === 0
        ? state
        : {
            said: { seq: (state.said?.seq ?? 0) + 1, text: done.join(" ") },
            waiting: left,
          };
    }
    default: {
      return action satisfies never;
    }
  }
};

/** The account a click signs in, when the click already names it. */
export const accountOf = (action: Action): { readonly account?: string } => {
  const account =
    action.kind === "page" ? action.account : action.input.account;
  return account === undefined ? {} : { account };
};
