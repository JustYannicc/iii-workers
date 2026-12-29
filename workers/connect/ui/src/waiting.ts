// Sign-ins started from the page and not yet finished. The sign-in runs in its own tab, on
// connect's published page, or for a web account in iii's Browser panel, where the person presses
// Continue on the row once signed in; when it finishes (an account connected, a key linked, or one left
// needing a person) connect raises connect::accounts::on-changed with the suite and the account.
// The page also follows the attempt itself, including failures that raise no account event.
import type { AccountEvent, codeSignIn } from "../../src/contracts.ts";
import { bothWays, readAs } from "./both-ways.ts";
import type { BothWays } from "./both-ways.ts";
import { ofService } from "./called.ts";
import type { RedirectConfirmation } from "./redirect-confirmation.ts";
import type { Action, SignInInput } from "./suites.ts";

export interface Waiting {
  readonly attempt?: string;
  /**
   * The tries before this one for the same account, whose tabs may still be open: whichever is
   * finished first connects it.
   */
  readonly earlier?: readonly string[];
  /** Its tab came back and opened this page: nothing else is known here of what it asked for. */
  readonly cameBack?: true;
  readonly registration?: RedirectConfirmation;
  /** A check started before Reconnect can still announce the old account's status. */
  readonly webReconnect?: true;
  /** Its account needed a sign-in at the click: once it works, this brought it back. */
  readonly needed?: true;
  readonly retry?: Action;
  readonly suite: string;
  readonly name: string;
  /** The suite's accounts at the click, by name: another one since came with this sign-in. */
  readonly beside?: readonly string[];
  /** The account the sign-in is for, once known; any account of the suite until then. */
  readonly account?: string;
  /**
   * For a web account signing in in iii's Browser panel: the service Continue is pressed for
   * (connect::accounts::web-continue), with the account, and the sign-in Cancel ends. A connect from
   * before says that only in its list.
   */
  readonly inBrowser?: {
    readonly open?: string;
    readonly service: string;
  };
  /** For an MCP server's account, whose sign-in mcp-client runs: the service has no suite's row. */
  readonly mcp?: McpWait;
  /** The site is being asked whether this sign-in worked: its result is on its way. */
  readonly checking?: true;
  /** A sign-in the person approves with a code. Only its attempt says that it failed. */
  readonly byCode?: true;
  /** That code, once connect has it: what the row shows until the sign-in ends. */
  readonly code?: SignInCode;
}

/** The account an MCP sign-in is for, when this page started it. */
export interface McpWait {
  /** Its entry's full name in mcp-client. */
  readonly server?: string;
  /** Whether it was connected at the click: the list then cannot tell that it finished. */
  readonly connected?: boolean;
}

/** The code to check on the provider's page, and that page's address exactly as connect gave it. */
export interface SignInCode {
  readonly code: string;
  readonly link: string;
  /** What the person does with it there. */
  readonly use: (typeof codeSignIn.output.Type)["use"];
  /** What the click asked for, to tell whether it connected once connect has forgotten it. */
  readonly asked: SignInInput;
  /** Whether it renews an account that worked at the click, whose status then cannot tell. */
  readonly worked: boolean;
}

export const stopWaiting = (
  waiting: readonly Waiting[],
  suite: string
): readonly Waiting[] => waiting.filter((each) => each.suite !== suite);

export const startWaiting = (
  waiting: readonly Waiting[],
  entry: Waiting
): readonly Waiting[] => [...stopWaiting(waiting, entry.suite), entry];

/** The tries `entry` goes on beside, as it is started: none of another account's sign-in. */
export const triedBefore = (
  waiting: readonly Waiting[],
  entry: Pick<Waiting, "account" | "suite">
): Pick<Waiting, "earlier"> => {
  const before = waiting.find((each) => each.suite === entry.suite);
  if (
    before === undefined ||
    (entry.account !== undefined && entry.account !== before.account)
  ) {
    return {};
  }
  const tries = [...(before.earlier ?? []), before.attempt].filter(
    (attempt) => attempt !== undefined
  );
  return tries.length === 0 ? {} : { earlier: tries };
};

const registrationFields = (registration: Waiting["registration"]) =>
  registration === undefined ? {} : { registration };

/** The account a wait is for, now that connect has made the link. */
export const nameWaiting = (
  waiting: readonly Waiting[],
  suite: string,
  account: string,
  attempt: string,
  registration?: Waiting["registration"]
): readonly Waiting[] =>
  waiting.map((each) =>
    each.suite === suite
      ? {
          ...each,
          ...registrationFields(registration),
          account: each.account ?? account,
          attempt,
        }
      : each
  );

// An account named: its sign-in finishing either way, but one by code only by connecting: a check
// can find the old sign-in broken while its code still waits. None named yet (a key or a site the page
// asks for): an account of the suite connecting, never a scheduled check finding one broken.
const matches = (entry: Waiting, event: AccountEvent) =>
  !entry.webReconnect &&
  event.service === entry.suite &&
  (entry.account === undefined || entry.byCode === true
    ? event.status === "connected"
    : event.status !== "removed") &&
  (entry.account === undefined || entry.account === event.account);

/** A web account's sign-in waiting in iii's Browser panel: its account, and Continue's service. */
export const inBrowserWaiting = (
  waiting: readonly Waiting[],
  suite: string,
  account: string,
  service: string,
  attempt: string,
  open?: string
): readonly Waiting[] =>
  waiting.map((each) =>
    each.suite === suite
      ? {
          ...each,
          account,
          attempt,
          inBrowser: open === undefined ? { service } : { open, service },
        }
      : each
  );

/**
 * What an event ends, and the sentence to announce for each wait it ends. The sentence names the
 * account by `who`, what it goes by on its row, or only the suite when the page does not know it yet
 * or that says no more; never connect's name for the account, or anything the event says in words.
 */
export const settle = (
  waiting: readonly Waiting[],
  event: AccountEvent,
  who?: string
): {
  readonly left: readonly Waiting[];
  readonly done: readonly string[];
} => {
  const over = waiting.filter((each) => matches(each, event));
  const named = who === undefined || who.trim() === "" ? undefined : who;
  return {
    done: over.map((each) => {
      const whom =
        named === undefined ? each.name : ofService(each.name, named);
      if (event.status === "connected") {
        return `${whom} is connected.`;
      }
      return event.not_confirmed === true
        ? `${whom}: the sign-in could not be confirmed.`
        : `${whom} still needs a sign-in.`;
    }),
    left: waiting.filter((each) => !over.includes(each)),
  };
};

/** The page's waits, and the last sentence it has to say about them. */
export interface WaitState {
  readonly undo: readonly { readonly suite: string; readonly action: Action }[];
  readonly waiting: readonly Waiting[];
  readonly said: { readonly seq: number; readonly text: BothWays } | null;
}

export type WaitAction =
  | { readonly type: "start"; readonly entry: Waiting }
  | {
      readonly type: "name";
      readonly registration?: Waiting["registration"];
      readonly attempt: string;
      readonly suite: string;
      readonly account: string;
    }
  | {
      readonly type: "in-browser";
      readonly attempt: string;
      readonly suite: string;
      readonly account: string;
      readonly service: string;
      /** connect's id of the open sign-in. */
      readonly open?: string | undefined;
    }
  | {
      readonly type: "code";
      readonly attempt: string;
      /** The wait it was started for, and no newer one of the suite. */
      readonly wait: Waiting;
      readonly account: string;
      readonly code: SignInCode;
    }
  | { readonly type: "continued"; readonly wait: Waiting }
  | { readonly type: "checking"; readonly wait: Waiting }
  | { readonly type: "done"; readonly suite: string }
  | {
      readonly type: "discarded";
      readonly suite: string;
      readonly account: string;
    }
  | { readonly type: "stop"; readonly suite: string }
  | {
      readonly type: "event";
      readonly event: AccountEvent;
      /** Who the event's account is, as its row shows it, when the page knows. */
      readonly who?: BothWays;
    };

export const noWaits: WaitState = { said: null, undo: [], waiting: [] };

// A change event can be lost. Keep the
// exact account as soon as Continue answers, or when the Browser panel finishes it first.
const withUndo = (state: WaitState, wait: Waiting | undefined): WaitState => {
  if (
    wait?.inBrowser === undefined ||
    wait.account === undefined ||
    !state.waiting.includes(wait)
  ) {
    return state;
  }
  const input = { account: wait.account, service: wait.inBrowser.service };
  const action: Action = {
    input: wait.webReconnect === true ? { ...input, again: true } : input,
    kind: "sign-in",
  };
  return {
    ...state,
    undo: [...withoutUndo(state, wait.suite), { action, suite: wait.suite }],
  };
};

const beingChecked = (state: WaitState, wait: Waiting): WaitState => ({
  ...state,
  waiting: state.waiting.map((each) =>
    each === wait ? { ...each, checking: true } : each
  ),
});

const withoutUndo = (state: WaitState, suite: string) =>
  state.undo.filter((entry) => entry.suite !== suite);

/** Every change to the waits in one place, so no event is lost between two renders. */
export const waits = (state: WaitState, action: WaitAction): WaitState => {
  switch (action.type) {
    case "start": {
      return {
        ...state,
        undo: withoutUndo(state, action.entry.suite),
        waiting: startWaiting(state.waiting, action.entry),
      };
    }
    case "name": {
      return {
        ...state,
        waiting: nameWaiting(
          state.waiting,
          action.suite,
          action.account,
          action.attempt,
          action.registration
        ),
      };
    }
    case "in-browser": {
      return {
        ...state,
        waiting: inBrowserWaiting(
          state.waiting,
          action.suite,
          action.account,
          action.service,
          action.attempt,
          action.open
        ),
      };
    }
    case "code": {
      const { account, attempt, code, wait } = action;
      return {
        ...state,
        waiting: state.waiting.map((each) =>
          each === wait ? { ...each, account, attempt, code } : each
        ),
      };
    }
    case "continued": {
      // Continue stays on the row: the tab asks again when its page was not ready.
      return beingChecked(withUndo(state, action.wait), action.wait);
    }
    case "checking": {
      return beingChecked(state, action.wait);
    }
    case "discarded": {
      return {
        ...state,
        undo: state.undo.filter(
          ({ action: { input }, suite }) =>
            suite !== action.suite || input.account !== action.account
        ),
      };
    }
    case "done": {
      return {
        ...state,
        undo: withoutUndo(state, action.suite),
        waiting: stopWaiting(state.waiting, action.suite),
      };
    }
    case "stop": {
      return { ...state, waiting: stopWaiting(state.waiting, action.suite) };
    }
    case "event": {
      const { event } = action;
      if (event.status === "removed") {
        return {
          ...state,
          waiting: state.waiting.filter(
            (entry) =>
              entry.suite !== event.service ||
              entry.account !== event.account ||
              entry.inBrowser === undefined
          ),
          undo: state.undo.filter(
            (entry) =>
              entry.suite !== event.service ||
              entry.action.input.account !== event.account
          ),
        };
      }
      const { event: ended, who = "" } = action;
      const settled = (live: boolean) =>
        settle(state.waiting, ended, readAs(who, live));
      const { done, left } = settled(true);
      const next =
        event.status === "connected"
          ? {
              ...state,
              undo: state.undo.filter(
                (entry) =>
                  entry.suite !== event.service ||
                  entry.action.input.account !== event.account
              ),
            }
          : withUndo(
              state,
              state.waiting.find((entry) => matches(entry, event))
            );
      return done.length === 0
        ? next
        : {
            ...next,
            said: {
              seq: (state.said?.seq ?? 0) + 1,
              text: bothWays((live) => settled(live).done.join(" ")),
            },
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
  const { account } = action.input;
  return account === undefined ? {} : { account };
};
