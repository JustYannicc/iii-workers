// A sign-in opens in a tab of its own, on connect's published sign-in page, and the console tab
// stays where it is. The tab opens inside the click, before the link is asked for, so the browser
// does not block it; it is cut from this page (no opener) before it goes anywhere, and closed
// again when there is nowhere it can go.
import type { signIn } from "../../src/contracts.ts";
import type { Action, SignInInput } from "./suites.ts";

/** What opening a sign-in needs of connect: the link it makes for a sign-in (connect::accounts::sign-in). */
export interface SignInLinks {
  readonly signIn: (input: SignInInput) => Promise<typeof signIn.output.Type>;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The address to open, or why it cannot be: not an address, not https (plain http only on the
 * machine itself), or connect's own machine while this console runs on another (public_url not
 * set), where the person's browser would find nothing.
 */
export const whyNotOpen = (
  url: string,
  consoleHost: string
): { readonly href: string } | { readonly why: string } => {
  if (!URL.canParse(url)) {
    return {
      why: `connect gave a sign-in link that is not an address (${url}). Check public_url in connect's settings.`,
    };
  }
  const parsed = new URL(url);
  const loopback = LOOPBACK.has(parsed.hostname);
  // Services accept a sign-in's return only over https, or on the machine itself.
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && loopback)
  ) {
    return {
      why: `connect gave a sign-in link that is not https (${url}). Set public_url in connect's settings to the https address a browser reaches the engine's http worker at.`,
    };
  }
  if (loopback && !LOOPBACK.has(consoleHost)) {
    return {
      why: `connect's sign-in links point at ${parsed.host}, the engine's own machine, which this browser cannot reach. Set public_url in connect's settings to the address a browser reaches the engine's http worker at.`,
    };
  }
  return { href: parsed.href };
};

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
 * account the sign-in is for when it is known; rejects with a sentence for the person.
 */
export const openSignIn = async (
  action: Action,
  api: SignInLinks,
  browser: Opener
): Promise<string | undefined> => {
  const tab = browser.open("", "_blank");
  if (tab === null) {
    throw new Error(
      "The browser did not open a new tab. Allow this console to open tabs and try again."
    );
  }
  tab.opener = null;
  try {
    const link =
      action.kind === "page"
        ? { account: action.account, url: action.url }
        : await api.signIn(action.input);
    const where = whyNotOpen(link.url, browser.host);
    if ("why" in where) {
      throw new Error(where.why);
    }
    if (tab.closed) {
      throw new Error("The sign-in tab was closed before it opened.");
    }
    tab.location.replace(where.href);
    return link.account;
  } catch (error) {
    tab.close();
    throw error;
  }
};
