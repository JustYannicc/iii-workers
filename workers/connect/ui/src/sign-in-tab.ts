// A sign-in opens in a tab of its own, at the provider or on the link's start page, and the console tab
// stays where it is. The tab opens inside the click, before the link is asked for, so the browser
// does not block it; it is cut from this page (no opener) before it goes anywhere, and closed
// again when there is nowhere it can go. A web account's sign-in opens no tab: it waits in a
// private tab of iii's Browser app, which the console opens beside this page as a panel.
import type { Host, useConfirm } from "@iii-dev/console-ui";

import type {
  signInTab,
  signIn,
  signInHereFn,
  webSignInFn,
} from "../../src/contracts.ts";
import { signInAddress } from "../../src/sign-in-address.ts";
import { whyNotOpen } from "../../src/sign-in-link.ts";
import { GENERIC, SaidHere } from "./failure-words.ts";
import type { Action, Mutable, SignInInput, SuiteRow } from "./suites.ts";

/** What opening a sign-in needs of connect: the link it makes for a sign-in (connect::accounts::sign-in). */
export interface SignInLinks {
  readonly signIn: (input: SignInInput) => Promise<typeof signIn.output.Type>;
}

export { whyNotOpen } from "../../src/sign-in-link.ts";

/** What a tab needs of the browser's window (the page passes the real one; tests a stand-in). */
export interface Opener {
  readonly open: (url: string, target: string) => SignInTab | null;
  readonly host: string;
}

export interface SignInTab {
  opener: unknown;
  readonly closed: boolean;
  readonly location: { readonly replace: (url: string) => void };
  readonly close: () => void;
}

/**
 * Opens the sign-in for `action` in a new tab. Resolves, once the tab is on its way, to the
 * account and the attempt to follow; rejects with a sentence for the person, a SaidHere
 * (failure-words.ts), and with whatever the browser or `api` threw otherwise, which the caller
 * does not show.
 */
export const openSignIn = async (
  action: Action,
  api: SignInLinks,
  browser: Opener,
  review?: ProviderReview
): Promise<Pick<typeof signIn.output.Type, "account" | "attempt">> => {
  const tab = browser.open("", "_blank");
  if (tab === null) {
    throw new SaidHere({
      message:
        "The browser did not open a new tab. Allow this console to open tabs and try again.",
    });
  }
  tab.opener = null;
  try {
    const link = await api.signIn(action.input);
    const where =
      review === undefined
        ? whyNotOpen(link.url, browser.host)
        : providerAddress(link, review, action.input.service, browser.host);
    if ("why" in where) {
      throw new SaidHere({ message: where.why });
    }
    if (tab.closed) {
      throw new SaidHere({
        message: "The sign-in tab was closed before it opened.",
      });
    }
    tab.location.replace(where.href);
    return { account: link.account, attempt: link.attempt };
  } catch (error) {
    tab.close();
    throw error;
  }
};

type ProviderReview = Extract<
  typeof signInTab.output.Type,
  { confirm: string }
>;
export type ConfirmProvider = ReturnType<typeof useConfirm>["confirm"];

const providerAddress = (
  link: typeof signIn.output.Type,
  review: ProviderReview,
  service: string,
  host: string
) => {
  const target = signInAddress(link.url, host);
  if ("why" in target) {
    return target;
  }
  if (
    link.account !== review.account ||
    link.service !== service ||
    target.origin !== review.address ||
    target.username !== "" ||
    target.password !== "" ||
    target.hash !== "" ||
    target.pathname.endsWith("/connect/start") ||
    target.searchParams.get("redirect_uri") !== review.callback ||
    target.searchParams.get("response_type") !== "code" ||
    target.searchParams.get("code_challenge_method") !== "S256" ||
    (target.searchParams.get("state") ?? "") === "" ||
    (target.searchParams.get("code_challenge") ?? "") === ""
  ) {
    return { why: GENERIC };
  }
  return target;
};

/** Confirm on Connections before opening a tab. Cancellation never requests a sign-in URL. */
export const openProvider = async (
  action: Action,
  browser: Opener,
  confirm: ConfirmProvider,
  ask: (
    input: typeof signInTab.input.Type
  ) => Promise<typeof signInTab.output.Type>
) => {
  const review = await ask(action.input);
  if (
    !("confirm" in review) ||
    (action.input.account !== undefined &&
      action.input.account !== review.account)
  ) {
    throw new SaidHere({ message: GENERIC });
  }
  const callback = signInAddress(review.callback, browser.host);
  if ("why" in callback) {
    throw new SaidHere({ message: callback.why });
  }
  const destination = signInAddress(review.address, browser.host);
  if (
    "why" in destination ||
    destination.origin !== review.address ||
    callback.username !== "" ||
    callback.password !== "" ||
    callback.search !== "" ||
    callback.hash !== "" ||
    !callback.pathname.endsWith("/connect/callback")
  ) {
    throw new SaidHere({ message: GENERIC });
  }
  const changes = review.moves.map(
    ({ name, from, to }) => `${name} moved from ${from} to ${to}.`
  );
  const accepted = await confirm({
    title: `Sign in at ${review.address}?`,
    description: [
      `Connect ${review.services.join(", ")} as ${review.account} using ${review.client}.`,
      ...changes,
    ].join(" "),
    confirmLabel: "Continue",
  });
  if (!accepted) {
    return;
  }
  return await openSignIn(
    action,
    {
      signIn: async (input) => {
        const confirmed = { ...input, confirm: review.confirm };
        const started = await ask(
          action.replace === undefined
            ? confirmed
            : { ...confirmed, replace: action.replace }
        );
        if (!("url" in started)) {
          throw new SaidHere({ message: GENERIC });
        }
        return started;
      },
    },
    browser,
    review
  );
};

/** The console's panels (host.panels): the page passes the real one; tests a stand-in. */
export type Panels = Pick<NonNullable<Host["panels"]>, "open">;

/** iii's Browser app, as a page of the console: it selects the session its context names. */
export const BROWSER_PAGE = "browser";

/** What connect::accounts::web-sign-in takes and answers. */
export type WebSignInInput = typeof webSignInFn.input.Type;
export type WebStarted = typeof webSignInFn.output.Type;

/** What a web account's sign-in needs of connect (connect::accounts::web-sign-in). */
export interface WebSignIns {
  readonly signIn: (input: WebSignInInput) => Promise<WebStarted>;
}

/**
 * The web account's sign-in a click starts, when its suite is used through a site's own pages: it
 * opens in iii's Browser panel, never in a tab. Undefined for any other click.
 */
export const webSignInOf = (
  suite: SuiteRow,
  action: Action
): WebSignInInput | undefined => {
  if (suite.takes !== "web") {
    return undefined;
  }
  const { account, service, again } = action.input;
  const input: Mutable<WebSignInInput> = { service };
  if (account !== undefined) {
    input.account = account;
    if (again === true) {
      input.again = true;
    }
  }
  if (action.origin !== undefined) {
    input.origin = action.origin;
  }
  if (action.appAccount !== undefined) {
    input.app_account = action.appAccount;
  }
  return input;
};

/**
 * Starts a web account's sign-in and, while it waits for the person, opens its tab in iii's
 * Browser panel. A console without panels opens nothing: the person finds the tab in the Browser
 * app. Rejects with connect's sentence when the sign-in cannot start.
 */
export const openWebSignIn = async (
  input: WebSignInInput,
  api: WebSignIns,
  panels: Panels | undefined
): Promise<WebStarted> => {
  const started = await api.signIn(input);
  if (started.state === "signing_in" && started.tab !== undefined) {
    panels?.open({
      context: { sessionId: started.tab },
      pageId: BROWSER_PAGE,
    });
  }
  return started;
};

/** What connect::accounts::sign-in-here takes and answers. */
export type SignInHereInput = typeof signInHereFn.input.Type;
export type HereAnswer = typeof signInHereFn.output.Type;

/** What a sign-in in iii's browser needs of connect (connect::accounts::sign-in-here). */
export interface HereSignIns {
  readonly signIn: (input: SignInHereInput) => Promise<HereAnswer>;
}

/**
 * The sign-in in iii's browser a click starts: a sign-in (not a link to a page) of a suite whose
 * consent page can open there, as the private tab or not, as the person chose. Undefined for any
 * other click, which opens a tab of the person's own as before.
 */
export const signInHereOf = (
  action: Action,
  ready: boolean,
  privateTab: boolean
): SignInHereInput | undefined => {
  // An Identity Center sign-in takes its region with its site, which the sign-in in iii's
  // browser does not: it opens in a tab of the person's own.
  if (!ready || action.input.region !== undefined) {
    return undefined;
  }
  const { account, again, service, site } = action.input;
  const input: Mutable<SignInHereInput> = { service };
  if (action.input.client_ref !== undefined) {
    input.client_ref = action.input.client_ref;
  }
  if (account !== undefined) {
    input.account = account;
  }
  if (again === true) {
    input.again = true;
  }
  if (site !== undefined) {
    input.site = site;
  }
  if (privateTab) {
    input.private = true;
  }
  if (action.replace !== undefined) {
    input.replace = action.replace;
  }
  return input;
};

/**
 * Starts a sign-in in iii's browser and opens its tab in the Browser panel beside this page. A
 * console without panels opens nothing: the person finds the tab in the Browser app. Answers
 * connect's answer, `elsewhere` included, for the caller to say why.
 */
export const openSignInHere = async (
  input: SignInHereInput,
  api: HereSignIns,
  panels: Panels | undefined
): Promise<HereAnswer> => {
  const answer = await api.signIn(input);
  if (answer.outcome === "opened") {
    panels?.open({ context: { sessionId: answer.tab }, pageId: BROWSER_PAGE });
  }
  return answer;
};
