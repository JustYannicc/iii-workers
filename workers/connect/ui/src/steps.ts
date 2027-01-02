// What a row of a service whose own worker signs it in shows, as plain data: where its sign-in is
// (nothing in progress, a QR code or a code to use, fields to fill, a tab of iii's browser, or why
// it stopped) and the one thing the row says. No React and no calls here: steps-state.ts drives the
// sign-in, one-flow/step-flow.tsx draws it. A step nobody answered is never drawn as connected or as
// gone.

import type { stepsList, StepShown } from "../../src/contracts.ts";
import { readable } from "./account-name.ts";
import { calledAmong, labelNumber, openly } from "./called.ts";
import type { Called } from "./called.ts";
import { isDetail } from "./personal.ts";

type ListedStep = (typeof stepsList.output.Type)["services"][number];

/** One service whose worker signs it in, as connect lists it, with the names connect gives. */
export type StepRow = Omit<ListedStep, "accounts"> & {
  readonly accounts: readonly (ListedStep["accounts"][number] & {
    readonly display_name?: string;
    /** When its worker last said how it is. */
    readonly checked_at?: string;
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
  /** The network took the person's own sign-in: nobody uses the account before they say it is theirs. */
  | { readonly kind: "whose"; readonly account: string; readonly name: string }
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
  if ("whose" in shown) {
    const { account, whose } = shown;
    return { phase: { account, kind: "whose", name: whose.name } };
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

/** Whether the row's worker serves its steps now: only then can a sign-in start or an account be vouched for. */
export const runs = (row: StepRow): boolean => row.reach === "running";

/**
 * Whether a sign-in of the row can start now: its worker runs and has not said it cannot. A row
 * that cannot says why before anything is pressed (one-flow/from-steps.ts).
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

/** Who an account is: its name, or the network's account when it has none to show. */
const accountWho = (account: StepAccountRow, network: string): string =>
  readable(account.display_name) ??
  readable(account.name) ??
  `${network} account`;

/** What the person calls an account: the name they gave it, else who it is. */
export const accountCalled = (
  account: StepAccountRow,
  network: string
): string => account.title ?? accountWho(account, network);

/**
 * An account's name as its list has it, like a suite's (look.ts's accountTitle): the one the person
 * gave it, with who it is; until it has one, who it is, or the network's account when it has no name
 * to show. It may be a phone number: the page shows what stepCalled says.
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

/** Its email or phone number: the network says it only as who the account is. */
const stepEmailOf = ({ name }: StepAccountRow): string | undefined =>
  [readable(name)].find(isDetail);

/** Whether nothing names it, neither the person nor its network. */
const isUnnamed = (account: StepAccountRow): boolean =>
  account.title === undefined &&
  readable(account.display_name) === undefined &&
  readable(account.name) === undefined;

/** What an account goes by on its row. */
export const stepCalled = (
  row: StepRow,
  account: StepAccountRow,
  /** Whether the console is on a stream or a shared screen. */
  live: boolean
): Called =>
  calledAmong(
    row.accounts
      .toSorted((a, b) => labelNumber(a.account) - labelNumber(b.account))
      .map((each) => {
        const { title, who } = stepAccountTitle(each, row.name);
        return {
          id: each.account,
          name: title,
          who:
            who ??
            readable(each.name) ??
            (isUnnamed(each) ? undefined : readable(each.display_name)),
          email: stepEmailOf(each),
          isGiven: each.title !== undefined,
          service: isUnnamed(each) ? row.name : undefined,
        };
      }),
    live
  ).get(account.account) ?? openly("Account");

/** The most a name Rename gives may hold, as connect takes it. */
export const MOST_TITLE_LENGTH = 64;

/** A name typed in Rename, as connect takes it: one line, without control characters, trimmed. */
export const tidyTitle = (typed: string): string =>
  typed.replaceAll(/\p{Cc}+/gu, " ").trim();

/** Why a name typed in Rename cannot be used for the account, if it cannot. */
export const whyNotStepTitle = (
  row: StepRow,
  account: StepAccountRow,
  title: string,
  live = false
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
  const other = row.accounts.find(
    (each) =>
      each.account !== account.account &&
      accountCalled(each, row.name) === title
  );
  if (other === undefined) {
    return null;
  }
  const shown = live ? stepCalled(row, other, true).tag : title;
  return `${row.name} has an account called ${shown} already.`;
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

/** Whether its service holds a signed-in account back until its person has seen to it there. */
export const isHeld = ({ reason_key: key }: StepAccountRow): boolean =>
  key === "steps.report.held";

/** The rows under one of the page's tabs, as suitesUnder sorts the suites. */
export const stepsUnder = (
  rows: readonly StepRow[],
  tab: "all" | "attention" | "connected" | "available"
): readonly StepRow[] => {
  if (tab === "attention") {
    return rows.filter((row) =>
      row.accounts.some(
        (account) => account.status === "needs_sign_in" || isHeld(account)
      )
    );
  }
  if (tab === "connected") {
    return rows.filter(
      (row) =>
        runs(row) &&
        row.accounts.some(
          (account) => account.status === "connected" && !isHeld(account)
        )
    );
  }
  if (tab === "available") {
    return rows.filter((row) => row.accounts.length === 0 && startable(row));
  }
  return rows;
};
