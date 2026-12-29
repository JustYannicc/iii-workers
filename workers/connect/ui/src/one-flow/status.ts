// The one place that decides what an account's state is and what the page calls it. There are five
// states, the same for every service, and Connected has one meaning: the last real request with
// this account was answered with success.

import { dayOf } from "../declared.ts";

export type State =
  | "checking"
  | "connected"
  | "error"
  | "needs_sign_in"
  /** The person said yes to its removal, which goes on. */
  | "removing";

/** The one thing to press while an account does not work. */
export type Fix =
  /** Opens the dialog, to sign in or give the key again. */
  | { readonly does: "sign-in" }
  | { readonly does: "check" }
  /** Does once more what did not go through. */
  | { readonly does: "retry" }
  /** Opens the form of the OAuth app it signs in through, whose secret is gone. */
  | { readonly does: "app" }
  /** Asks about a sign-in that was not confirmed, and starts no other. */
  | { readonly does: "confirm" }
  /** Asks whether to remove it, where nothing else helps. */
  | { readonly does: "remove" }
  /** Opens what the service needs from the person, such as a password. */
  | { readonly does: "give" }
  /** Opens a page of connect's own, where the person allows its use. */
  | { readonly does: "allow"; readonly url: string }
  /** Signs in again only what belongs to the account and has ended, not the account. */
  | { readonly does: "part" }
  /** Opens the provider's page that switches on the APIs the account's services need. */
  | { readonly does: "switch-on"; readonly url: string };

/** One that is a page to open. */
export type PageFix = Extract<Fix, { readonly url: string }>;

export const FIX_WORDS: Readonly<Record<Fix["does"], string>> = {
  allow: "Allow",
  app: "Give the secret",
  check: "Check now",
  confirm: "Check again",
  give: "Give it",
  part: "Sign in again",
  remove: "Remove",
  retry: "Try again",
  "sign-in": "Sign in again",
  "switch-on": "Switch on",
};

export interface Status {
  /** None where nothing shows whether it works, or that it does not: `said` says so. */
  readonly state?: State;
  readonly fix?: Fix;
  /** The last check got no answer: what it said before still stands. */
  readonly unanswered?: true;
  /** Something keeps it from being checked: only when it last was can be said. */
  readonly stopped?: true;
  /** Its key or sign-in was taken: what is wrong is something else, which `said` says. */
  readonly saved?: true;
  /** What is wrong is that APIs of its services are switched off at the provider. */
  readonly apis?: true;
  /** What its service says against it, where `said` names something else to do first. */
  readonly refused?: string;
  /** What is wrong, or why nothing is known, in one sentence. */
  readonly said?: string;
  /** When a request with the account last succeeded, in milliseconds. */
  readonly workedAt?: number;
}

export const STATE_WORDS: Readonly<Record<State, string>> = {
  checking: "Checking",
  connected: "Connected",
  error: "Error",
  needs_sign_in: "Needs sign-in",
  removing: "Removing…",
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const counted = (count: number, unit: string): string =>
  `${count} ${unit}${count === 1 ? "" : "s"} ago`;

const JUST_NOW = "just now";

/** How long ago a time was, as a person says it; from a week on, its day. */
export const agoOf = (at: number, now: number): string => {
  const passed = now - at;
  if (passed < MINUTE) {
    return JUST_NOW;
  }
  if (passed < HOUR) {
    return counted(Math.floor(passed / MINUTE), "minute");
  }
  if (passed < DAY) {
    return counted(Math.floor(passed / HOUR), "hour");
  }
  return passed < 7 * DAY
    ? counted(Math.floor(passed / DAY), "day")
    : `on ${dayOf(new Date(at).toISOString(), new Date(now))}`;
};

/** When the account last worked, and whether the last check got no answer. */
export const workedWords = (
  { state, stopped, unanswered, workedAt }: Status,
  now: number
): string | undefined => {
  const ago = workedAt === undefined ? undefined : agoOf(workedAt, now);
  if (unanswered === true) {
    // Two "just now" in one line would say both that it was checked and that it wasn't.
    if (ago === undefined || ago === JUST_NOW) {
      return "Couldn't check just now. We'll try again.";
    }
    // One that was refused has been checked since it last worked.
    return `Couldn't check just now. Last ${state === "error" ? "worked" : "checked"} ${ago}.`;
  }
  if (ago === undefined || (stopped === true && ago === JUST_NOW)) {
    return;
  }
  if (stopped === true) {
    return `Last checked ${ago}.`;
  }
  return state === "error" ? `Last worked ${ago}.` : `Checked ${ago}`;
};
