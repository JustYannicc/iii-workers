// The words around using the proposed shares: the question before the proxy is changed, and how a
// switch went. Held to gateway::balance::apply by its own types.
import { ConsoleNotConnected } from "iii-effect-ui";
import { CallFailed } from "iii-effect/contract";

import type {
  balanceApply,
  BalanceFailed,
} from "../../src/balance-contract.ts";
import type { DestinationNotAllowed } from "../../src/destination-error.ts";
import type { UnknownInstance } from "../../src/failures.ts";
import { nameInQuestion } from "./account-name.ts";
import { labName } from "./format.ts";
import type { BalanceExplain, BalanceVendor } from "./types.ts";

/** The labs whose shares can be written to the proxy. */
export type SharedLab = (typeof balanceApply.input.Type)["provider"];
export const SHARED_LABS: readonly SharedLab[] = ["claude", "codex"];
export const isSharedLab = (kind: string): kind is SharedLab =>
  SHARED_LABS.some((lab) => lab === kind);

/** The labs that are switched on, also one whose mode was turned off since. */
export const labsSwitchedOn = ({ applying }: BalanceExplain) =>
  SHARED_LABS.filter((lab) => applying?.providers.includes(lab) ?? false);

const vendorOf = ({ vendors }: BalanceExplain, lab: SharedLab) =>
  vendors.find(({ kind }) => kind === lab);

/** Whether the mode of a lab is off, and with it its shares, also while it is switched on. */
export const isModeOff = (vendor: BalanceVendor | undefined) =>
  vendor?.mode === "off";

export interface Question {
  readonly confirmLabel: string;
  readonly lines: readonly string[];
  readonly title: string;
}

// The proxy forgets which account a conversation is on whenever its strategy changes, for every lab.
const moves = (again: string) =>
  `Running conversations of every lab can move to another account once now${again}.`;

// While another lab stays on, a 0 that did nothing before is only given back with the last stop.
const ZERO =
  "An account that had weight 0 gets that back by the time every lab is stopped, and its running conversations can then go to another account.";

/** The other lab that is switched on: its shares stay, or only its switch when its mode is off. */
const stays = (explain: BalanceExplain, other: SharedLab) =>
  isModeOff(vendorOf(explain, other))
    ? `${labName(other)} stays switched on, with its mode off.`
    : `The shares for ${labName(other)} stay in use.`;

/** The question before `lab`'s shares are used. */
export const startQuestionText = (
  lab: SharedLab,
  explain: BalanceExplain,
  /** On a stream or a shared screen: an account goes by its tag. */
  live = false
): Question => {
  const name = labName(lab);
  const others = labsSwitchedOn(explain).filter((each) => each !== lab);
  const skipped = (vendorOf(explain, lab)?.accounts ?? []).filter(
    ({ reason }) => reason === "skipped"
  );
  return {
    confirmLabel: "Use the shares",
    lines: [
      `The proxy then spreads new ${name} conversations over the accounts by these shares, and each conversation stays on its account until that one is used up.`,
      ...(others.length === 0
        ? [moves(", and once more when you stop")]
        : [
            ...others.map((other) => stays(explain, other)),
            "Running conversations stay on their accounts, unless the proxy’s routing was changed by hand since.",
          ]),
      ...skipped.map(
        (account) =>
          `${nameInQuestion(account, live)} is set to skip: its running conversations go to another account with their next request and don’t come back.`
      ),
    ],
    title: `Use these shares for ${name}?`,
  };
};

/** The question before `lab`'s shares are no longer used. */
export const stopQuestionText = (
  lab: SharedLab,
  explain: BalanceExplain
): Question => {
  const name = labName(lab);
  const others = labsSwitchedOn(explain).filter((each) => each !== lab);
  return {
    confirmLabel: "Stop using them",
    lines:
      others.length === 0
        ? [
            "The proxy gets back the routing and the weights it had before. What somebody else changed since stays as it is.",
            ZERO,
            moves(""),
          ]
        : [
            `The ${name} accounts get back the weights they had before.`,
            ZERO,
            ...others.map((other) => stays(explain, other)),
          ],
    title: `Stop using these shares for ${name}?`,
  };
};

const WEIGHT_0 = "weight_0_on_";
const MODE_OFF = "mode_off_for_";

/** Why the gateway refused before it touched the proxy; undefined for any other reason. */
const refusal = (reason: string): string | undefined => {
  if (reason.startsWith(WEIGHT_0)) {
    return `${reason.slice(WEIGHT_0.length)} has weight 0 in the proxy and would get no new conversation at all. Give it a weight of at least 1 there first.`;
  }
  if (reason.startsWith(MODE_OFF)) {
    return `the balancing mode of ${labName(reason.slice(MODE_OFF.length))} is off in the settings.`;
  }
  if (reason === "changed_meanwhile") {
    return "somebody switched the shares of a lab meanwhile.";
  }
  return reason === "unknown_strategy"
    ? "the proxy’s file names a routing strategy that could not be put back later."
    : undefined;
};

export type ApplyFailure =
  | BalanceFailed
  | CallFailed
  | ConsoleNotConnected
  | DestinationNotAllowed
  | UnknownInstance;

/** What became of the proxy, from what the gateway says is in use after the failure. */
const standing = (lab: SharedLab, now: BalanceExplain | undefined): string => {
  if (now === undefined) {
    return "The page could not read what is in use now.";
  }
  if (now.applying?.unfinished === true) {
    return "The gateway puts the proxy back as it was by itself, for every lab.";
  }
  return labsSwitchedOn(now).includes(lab)
    ? "These shares are still in use."
    : "These shares are not in use.";
};

/** What was asked of the gateway, and what this page read after it. */
export interface Asked {
  readonly lab: SharedLab;
  /** Undefined when it could not be read. */
  readonly now: BalanceExplain | undefined;
  readonly on: boolean;
}

/** A switch that failed, in words that say what became of the proxy. */
export const failedText = (
  failure: ApplyFailure,
  { lab, now, on }: Asked
): string => {
  if (failure instanceof ConsoleNotConnected) {
    return "Nothing was sent: this page is not connected to iii right now.";
  }
  if (failure instanceof CallFailed) {
    const wentThrough =
      now !== undefined &&
      now.applying?.unfinished !== true &&
      labsSwitchedOn(now).includes(lab) === on;
    return wentThrough
      ? `The gateway did not answer, but it went through. ${standing(lab, now)}`
      : `The gateway did not answer, so this may still go through. ${standing(lab, now)}`;
  }
  if (failure._tag !== "BalanceFailed") {
    return `Nothing was changed: ${failure.message}`;
  }
  const refused = refusal(failure.reason);
  return refused === undefined
    ? `This did not go through. ${standing(lab, now)}`
    : `Nothing was changed: ${refused}`;
};
