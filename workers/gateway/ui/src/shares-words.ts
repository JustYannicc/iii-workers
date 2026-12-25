// The words around using the proposed shares: the question before the proxy is changed, and how a
// switch went. Held to gateway::balance::apply by its own types.
import * as Data from "effect/Data";
import { ConsoleNotConnected } from "iii-effect-ui";
import { CallFailed } from "iii-effect/contract";

import type {
  balanceApply,
  BalanceFailed,
} from "../../src/balance-contract.ts";
import type { DestinationNotAllowed } from "../../src/destination-error.ts";
import type { UnknownInstance } from "../../src/failures.ts";
import { accountName } from "./account-name.ts";
import { labName } from "./format.ts";
import type { BalanceVendor } from "./types.ts";

/** The labs whose shares can be written to the proxy. */
export type SharedLab = (typeof balanceApply.input.Type)["providers"][number];
export const SHARED_LABS: readonly SharedLab[] = ["claude", "codex"];
export const isSharedLab = (kind: string): kind is SharedLab =>
  SHARED_LABS.some((lab) => lab === kind);

const names = (labs: readonly string[]) => labs.map(labName).join(" and ");

// The proxy forgets which account a conversation is on whenever its strategy changes, for every lab.
const moves = (again: string) =>
  `Running conversations of every lab can move to another account once now${again}.`;

export interface Question {
  readonly confirmLabel: string;
  readonly lines: readonly string[];
  readonly title: string;
}

/** The question before `lab`'s shares are used, while those of `others` already are. */
export const startQuestionText = (
  lab: SharedLab,
  vendor: BalanceVendor | undefined,
  others: readonly SharedLab[]
): Question => {
  const name = labName(lab);
  const skipped = (vendor?.accounts ?? []).filter(
    ({ reason }) => reason === "skipped"
  );
  return {
    confirmLabel: "Use the shares",
    lines: [
      `The proxy then spreads new ${name} conversations over the accounts by these shares, and each conversation stays on its account until that one is used up.`,
      others.length === 0
        ? moves(", and once more when you stop")
        : `The shares for ${names(others)} stay in use, and running conversations stay on their accounts.`,
      ...skipped.map(
        (account) =>
          `${accountName(account)} is set to skip: its running conversations go to another account with their next request and don’t come back.`
      ),
    ],
    title: `Use these shares for ${name}?`,
  };
};

/** The question before `lab`'s shares are no longer used, while those of `others` stay. */
export const stopQuestionText = (
  lab: SharedLab,
  others: readonly SharedLab[]
): Question => {
  const name = labName(lab);
  return {
    confirmLabel: "Stop using them",
    lines:
      others.length === 0
        ? [
            "The proxy gets back the weights and the routing it had before. What somebody else changed since stays as it is.",
            moves(""),
          ]
        : [
            `The ${name} accounts get back the weights they had before. The shares for ${names(others)} stay in use.`,
          ],
    title: `Stop using these shares for ${name}?`,
  };
};

const WEIGHT_0 = "weight_0_on_";
const MODE_OFF = "mode_off_for_";

/** Why the gateway refused to switch on; undefined for a reason that is no refusal. */
const refusal = (reason: string): string | undefined => {
  if (reason.startsWith(WEIGHT_0)) {
    return `${reason.slice(WEIGHT_0.length)} has weight 0 in the proxy and would get no new conversation at all. Give it a weight of at least 1 there first.`;
  }
  if (reason.startsWith(MODE_OFF)) {
    return `the balancing mode of ${labName(reason.slice(MODE_OFF.length))} is off in the settings.`;
  }
  return reason === "unknown_strategy"
    ? "the proxy’s file names a routing strategy that could not be put back later."
    : undefined;
};

/** The page did not send anything: it could not see what is in use now. */
export class SharesUnsent extends Data.TaggedError("SharesUnsent")<{
  readonly why: "moved" | "unread";
}> {}

export type ApplyFailure =
  | BalanceFailed
  | CallFailed
  | ConsoleNotConnected
  | DestinationNotAllowed
  | SharesUnsent
  | UnknownInstance;

/** A switch that failed, in words that say what became of the proxy. */
export const failedText = (failure: ApplyFailure): string => {
  if (failure instanceof ConsoleNotConnected) {
    return "Nothing was sent: this page is not connected to iii right now.";
  }
  if (failure instanceof CallFailed) {
    return "The gateway did not answer, so this may have gone through. The page reads again what is in use.";
  }
  switch (failure._tag) {
    case "SharesUnsent": {
      return failure.why === "moved"
        ? "Nothing was sent: the gateway’s settings now name another proxy."
        : "Nothing was sent: the gateway could not say what is in use now.";
    }
    case "BalanceFailed": {
      const refused = refusal(failure.reason);
      return refused === undefined
        ? "This did not go through. The gateway puts back by itself what it had changed in the proxy."
        : `Nothing was changed: ${refused}`;
    }
    case "DestinationNotAllowed":
    case "UnknownInstance": {
      return `Nothing was changed: ${failure.message}`;
    }
    default: {
      return failure satisfies never;
    }
  }
};
