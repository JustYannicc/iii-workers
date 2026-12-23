// What a row of a service whose own worker signs it in shows, as plain data: where its sign-in is
// (nothing in progress, a QR code or a code to use, fields to fill, a tab of iii's browser, or why
// it stopped) and the one thing the row says. No React and no calls here: steps-state.ts drives the
// sign-in, step-row.tsx draws it. A row says one true thing at a time, and a step nobody answered
// is never drawn as connected or as gone.

import type { stepsList, StepShown } from "../../src/contracts.ts";
import { readable } from "./account-name.ts";

type ListedStep = (typeof stepsList.output.Type)["services"][number];

/** One service whose worker signs it in, as connect lists it, with the names connect gives. */
export type StepRow = Omit<ListedStep, "accounts"> & {
  readonly accounts: readonly (ListedStep["accounts"][number] & {
    readonly display_name?: string;
  })[];
};
export type StepAccountRow = StepRow["accounts"][number];

/** What a sign-in that waits for the person shows. */
type Showing =
  | {
      readonly kind: "qr";
      readonly data: string;
      readonly expiresAt: string;
      readonly instead?: Instead;
    }
  | {
      readonly kind: "code";
      readonly code: string;
      readonly expiresAt: string;
      readonly instead?: Instead;
    }
  | {
      readonly kind: "ask";
      readonly fields: readonly AskedField[];
    }
  | { readonly kind: "browser"; readonly tab: string };

export interface Instead {
  readonly label: string;
  readonly input: Readonly<Record<string, string>>;
}

export interface AskedField {
  readonly kind: "text" | "password" | "phone" | "code";
  readonly label: string;
  readonly name: string;
}

/** What a row's buttons ask of the page. */
export interface StepActions {
  /** A sign-in: of a new account under the name the person gave it, or of `account` again. */
  readonly start: (account?: string, replace?: boolean) => void;
  readonly answer: (values: Readonly<Record<string, string>>) => void;
  readonly instead: (input: Readonly<Record<string, string>>) => void;
  readonly retry: () => void;
  readonly cancel: () => void;
  /** Remove: asks the person first, unless `again` after a removal its worker did not answer. */
  readonly forget: (account: string, again?: boolean) => void;
  /** Rename: the name the page shows for the account; the account itself stays as it is. */
  readonly rename: (account: string, title: string) => void;
  readonly openTab: (tab: string) => void;
}

/** Where a row's sign-in is now. */
export type Phase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "asking";
      /** The account the sign-in is for, when connect said; again: one already listed. */
      readonly account: string | undefined;
      readonly signInId: string | undefined;
    }
  | (Showing & {
      readonly attempt?: string;
      readonly account: string;
      readonly signInId: string;
    })
  /** Another page has this service's sign-in: start here instead, or leave it. */
  | {
      readonly kind: "elsewhere";
      readonly why: string;
      /** The account this page asked to sign in again, which Start here instead asks for. */
      readonly account?: string;
    }
  /** It stopped: refused, run out, cancelled elsewhere. Nothing is in progress. */
  | { readonly kind: "stopped"; readonly why: string }
  /** Nothing was decided: try again, which goes on with the same sign-in when there is one. */
  | {
      readonly kind: "away";
      readonly why: string;
      readonly account: string | undefined;
      readonly signInId: string | undefined;
    };

export const IDLE: Phase = { kind: "idle" };

/** What one answer of connect's makes of the row: its next phase, and who signed in, if done. */
export interface Answered {
  readonly phase: Phase;
  /** Who signed in, if done: empty when connect had no name to show. */
  readonly signedIn?: string;
}

export const phaseOf = (shown: StepShown): Answered => {
  if ("done" in shown) {
    return { phase: IDLE, signedIn: readable(shown.done.name) ?? "" };
  }
  if ("refused" in shown) {
    return { phase: { kind: "stopped", why: shown.refused.why } };
  }
  if ("ended" in shown) {
    return { phase: { kind: "stopped", why: shown.ended.why } };
  }
  if ("elsewhere" in shown) {
    return { phase: { kind: "elsewhere", why: shown.elsewhere.why } };
  }
  if ("unavailable" in shown) {
    return {
      phase: {
        account: undefined,
        kind: "away",
        signInId: undefined,
        why: shown.unavailable.why,
      },
    };
  }
  const step = { account: shown.account, signInId: shown.sign_in_id };
  const at =
    shown.attempt === undefined ? step : { ...step, attempt: shown.attempt };
  if ("ask" in shown) {
    return { phase: { ...at, fields: shown.ask, kind: "ask" } };
  }
  if ("browser" in shown) {
    return { phase: { ...at, kind: "browser", tab: shown.browser.tab } };
  }
  const instead = shown.instead === undefined ? {} : { instead: shown.instead };
  return shown.show === "qr"
    ? {
        phase: {
          ...at,
          ...instead,
          data: shown.data,
          expiresAt: shown.expires_at,
          kind: "qr",
        },
      }
    : {
        phase: {
          ...at,
          ...instead,
          code: shown.code,
          expiresAt: shown.expires_at,
          kind: "code",
        },
      };
};

/** Whether the row waits on the person with something shown, and asks again on its own. */
export const keepsAsking = (phase: Phase): boolean =>
  phase.kind === "qr" || phase.kind === "code" || phase.kind === "browser";

/** Whether a sign-in is in progress on this page, whatever it shows. */
export const inProgress = (phase: Phase): boolean =>
  phase.kind === "asking" ||
  phase.kind === "ask" ||
  keepsAsking(phase) ||
  (phase.kind === "away" && phase.signInId !== undefined);

/** The sign-in this page has in progress, if it has one: what Cancel stops. */
export const signInOf = (
  phase: Phase
): { readonly signInId: string; readonly account: string } | undefined => {
  if (
    phase.kind === "qr" ||
    phase.kind === "code" ||
    phase.kind === "ask" ||
    phase.kind === "browser"
  ) {
    return { account: phase.account, signInId: phase.signInId };
  }
  return (phase.kind === "away" || phase.kind === "asking") &&
    phase.signInId !== undefined &&
    phase.account !== undefined
    ? { account: phase.account, signInId: phase.signInId }
    : undefined;
};

/** What the row's status says: one of the kit's, with the row's own words. */
export interface RowLook {
  readonly status: "connected" | "disconnected" | "error" | "importing";
  readonly label: string;
}

/** Whether the row's worker serves its steps now: only then can a sign-in start or an account be vouched for. */
export const runs = (row: StepRow): boolean => row.reach === "running";

/**
 * Whether a sign-in of the row can start now: its worker runs and has not said it cannot. A row
 * that cannot offers no start, and says why before anything is pressed (rowLine).
 */
export const startable = (row: StepRow): boolean =>
  runs(row) && row.unavailable === undefined;

/** What removing an account does, as its dialog says it before the person agrees. */
export const removalSays = (
  name: string,
  removing: string | undefined,
  who: string
): string => {
  const here = `${name} signs ${who} out on this machine, and iii stops using it.`;
  return removing === undefined ? here : `${here} ${removing}`;
};

/** The row's one status: waiting for the person first, then what its accounts are. */
export const rowLook = (row: StepRow, phase: Phase): RowLook => {
  if (inProgress(phase) || phase.kind === "elsewhere") {
    return { label: "Waiting for you", status: "importing" };
  }
  if (!runs(row) && (row.accounts.length > 0 || row.reach === "unknown")) {
    // Nothing answered for it: never shown as connected, nor as gone.
    return { label: "Can't check", status: "disconnected" };
  }
  if (row.accounts.some((account) => account.status === "connected")) {
    return { label: "Connected", status: "connected" };
  }
  if (row.accounts.length > 0) {
    return { label: "Needs sign-in", status: "error" };
  }
  return { label: "Not connected", status: "disconnected" };
};

/** Who an account is: its name, or the network's account when it has none to show. */
export const accountWho = (account: StepAccountRow, network: string): string =>
  readable(account.display_name) ??
  readable(account.name) ??
  `${network} account`;

/** The accounts that were connected, named, as a list in words. */
const wasConnected = (row: StepRow): string | undefined => {
  const named = row.accounts.filter(
    (account) =>
      account.status === "connected" && readable(account.name) !== undefined
  );
  if (named.length === 0) {
    return row.accounts.some((account) => account.status === "connected")
      ? "Was connected."
      : undefined;
  }
  const names = named.map((account) => account.name);
  const last = names.pop();
  const listed =
    names.length === 0 ? last : `${names.join(", ")} and ${last ?? ""}`;
  return `Was connected as ${listed ?? ""}.`;
};

/** What the row says under its name, in one sentence, when no step speaks for it. */
export const rowLine = (row: StepRow, phase: Phase): string | undefined => {
  if (phase.kind !== "idle") {
    return undefined;
  }
  const was = wasConnected(row);
  if (row.reach === "not_running") {
    const notRunning = `${row.name} isn't running on this machine right now.`;
    if (was !== undefined) {
      return `${was} ${notRunning}`;
    }
    return row.accounts.length === 0
      ? `${row.name} can't be signed in right now: it isn't running here.`
      : notRunning;
  }
  if (row.reach === "unknown") {
    if (was !== undefined) {
      return `${was} Couldn't check ${row.name} just now.`;
    }
    return row.accounts.length === 0
      ? `Couldn't check whether ${row.name} can be signed in right now.`
      : `Couldn't check ${row.name} just now.`;
  }
  if (row.unavailable !== undefined) {
    return was === undefined ? row.unavailable : `${was} ${row.unavailable}`;
  }
  return row.accounts.length === 0
    ? `No account connected yet. Connect ${row.name} so iii can use it.`
    : undefined;
};

/** What the person calls an account: the name they gave it, else who it is. */
export const accountCalled = (
  account: StepAccountRow,
  network: string
): string => account.title ?? accountWho(account, network);

/**
 * How an account is titled on its row, as a suite's accounts are (look.ts's accountTitle): the name
 * the person gave it, with who it is under it; until it has one, who it is, or the network's
 * account when it has no name to show. Its badge says its state.
 */
export interface StepAccountTitle {
  readonly title: string;
  /** Who it is, under the title: left out until it is named, or when it has no name to show. */
  readonly who?: string;
}

export const stepAccountTitle = (
  account: StepAccountRow,
  network: string
): StepAccountTitle => {
  const who = accountWho(account, network);
  const { title } = account;
  if (title === undefined) {
    return { title: who };
  }
  const identity = readable(account.name) ?? readable(account.display_name);
  return identity === undefined || identity === title
    ? { title }
    : { title, who: identity };
};

/** Why a name typed for a new account of the row cannot be used, if it cannot. */
export const whyNotStepName = (
  row: StepRow,
  account: string
): string | null => {
  if (account === "") {
    return "Give it a name, such as work or personal.";
  }
  return row.accounts.some((each) => each.account === account)
    ? `${account} is here already.`
    : null;
};

/** The most a name Rename gives may hold, as connect takes it. */
export const MOST_TITLE_LENGTH = 64;

/** A name typed in Rename, as connect takes it: one line, without control characters, trimmed. */
export const tidyTitle = (typed: string): string =>
  typed.replaceAll(/\p{Cc}+/gu, " ").trim();

/** Why a name typed in Rename cannot be used for the account, if it cannot. */
export const whyNotStepTitle = (
  row: StepRow,
  account: StepAccountRow,
  title: string
): string | null => {
  if (title === "") {
    return "Give it a name, such as work or personal.";
  }
  if (title.length > MOST_TITLE_LENGTH) {
    return `Keep it to ${MOST_TITLE_LENGTH} characters.`;
  }
  if (title === account.title) {
    return "It has that name already.";
  }
  return row.accounts.some(
    (each) =>
      each.account !== account.account &&
      accountCalled(each, row.name) === title
  )
    ? `${row.name} has an account called ${title} already.`
    : null;
};

/** An account's status beside it: never connected while its worker could not vouch for it. */
export const accountLook = (
  account: StepAccountRow,
  running: boolean
): RowLook => {
  if (account.status !== "connected") {
    return { label: "Needs sign-in", status: "error" };
  }
  return running
    ? { label: "Connected", status: "connected" }
    : { label: "Can't check", status: "disconnected" };
};

/** What the person does with what is shown, in one sentence. */
export const doThis = (phase: Phase, name: string): string | undefined => {
  if (phase.kind === "qr") {
    return `Scan this QR code with ${name} on your phone.`;
  }
  if (phase.kind === "code") {
    return `Enter this code in ${name} on your phone.`;
  }
  if (phase.kind === "browser") {
    return `Sign in to ${name} in the Browser panel. This row moves on when you're done.`;
  }
  if (phase.kind === "ask") {
    return `${name} needs this to continue.`;
  }
  return phase.kind === "asking" ? `Asking ${name}…` : undefined;
};

/** Seconds left until `expiresAt`, never below zero. */
export const secondsLeft = (expiresAt: string, now: number): number =>
  Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));

/** How long what is shown still works, in words; once it ran out, that a new one is coming. */
export const lastsFor = (expiresAt: string, now: number): string => {
  const left = secondsLeft(expiresAt, now);
  if (left === 0) {
    return "This one ran out. Waiting for a new one…";
  }
  return left >= 120
    ? `Works for about ${Math.round(left / 60)} more minutes.`
    : `Works for ${left} more seconds.`;
};

/** The rows under one of the page's tabs, as suitesUnder sorts the suites. */
export const stepsUnder = (
  rows: readonly StepRow[],
  tab: "all" | "attention" | "connected" | "available"
): readonly StepRow[] => {
  if (tab === "attention") {
    return rows.filter((row) =>
      row.accounts.some((account) => account.status === "needs_sign_in")
    );
  }
  if (tab === "connected") {
    return rows.filter(
      (row) =>
        runs(row) &&
        row.accounts.some((account) => account.status === "connected")
    );
  }
  if (tab === "available") {
    return rows.filter((row) => row.accounts.length === 0 && startable(row));
  }
  return rows;
};
