/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What only the person does in SimpleLogin: it hands over, changes or ends the account, or spends
// money. Each has a function anyway, so an agent that reaches for it learns why and where the
// person does it; it always fails with NotPossible and sends nothing.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { account, Failure, Done } from "../shapes.ts";

/** Something only the person does: it hands over or ends the account, or spends money. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    capability: Schema.String,
    reason: Schema.String,
  }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

export interface Impossible {
  readonly capability: string;
  readonly reason: string;
}

const impossible = <C extends object>(
  does: string,
  why: Impossible,
  make: (parts: {
    description: string;
    error: Schema.Union<readonly [typeof Failure, typeof NotPossible]>;
    onBehalf: "nobody_else";
    refuses: string;
  }) => C
) =>
  Object.assign(
    make({
      description: `${does} An agent never does this, so it always fails with NotPossible: ${why.reason}`,
      error: Schema.Union([Failure, NotPossible]),
      // The person's own account; paying is marked a spend where it is defined.
      onBehalf: "nobody_else",
      refuses: why.reason,
    }),
    { why }
  );

const THE_PERSON =
  "it hands over, changes or ends the account itself, which only the person does, on SimpleLogin's own pages.";

const accountAction = (
  id: string,
  title: string,
  does: string,
  capability: string,
  reason = THE_PERSON
) =>
  impossible(does, { capability, reason }, (parts) =>
    defineFunction({
      ...parts,
      title,
      id,
      input: takesOnly(Schema.Struct({ account })),
      output: Done,
    })
  );

export const changePassword = accountAction(
  "simplelogin::account::password",
  "Change the password (not offered)",
  "Changes the SimpleLogin account's password.",
  "Changing the password"
);

export const twoFactor = accountAction(
  "simplelogin::account::two-factor",
  "Change two-factor sign-in (not offered)",
  "Turns two-factor sign-in or security keys on or off, or shows recovery codes.",
  "Two-factor sign-in"
);

export const createApiKey = accountAction(
  "simplelogin::account::api-key",
  "Create an API key (not offered)",
  "Makes a new API key for the account.",
  "Making an API key",
  `${THE_PERSON} A key is linked to this engine once, through connect's page.`
);

const UPGRADE = "simplelogin::account::upgrade";

// Paying is a spend: were it ever offered, it would run only on the person's approval of exactly
// that call, so the contract keeps that failure and the line approval-gate would show.
export const upgradePlan = impossible(
  "Buys or changes the SimpleLogin plan.",
  {
    capability: "Paying for a plan",
    reason:
      "payment details never pass through an agent; the person upgrades on SimpleLogin's (Proton's) own checkout.",
  },
  (parts) =>
    defineFunction({
      title: "Upgrade the account (not offered)",
      ...parts,
      approvalDescribe: describeId({ id: UPGRADE }),
      error: Schema.Union([Failure, NotPossible, NeedsPersonApproval]),
      id: UPGRADE,
      input: takesOnly(Schema.Struct({ account })),
      onBehalf: "spends",
      output: Done,
    })
);

/** What approval-gate would show the person deciding on a plan bought. */
export const describeUpgradePlan = describeContract(upgradePlan);

const DELETE_ACCOUNT = "simplelogin::account::delete";

// Were it ever offered, it would run only on the person's approval of exactly that call.
export const deleteAccount = impossible(
  "Deletes the SimpleLogin account and every alias in it.",
  { capability: "Deleting the account", reason: THE_PERSON },
  (parts) =>
    defineFunction({
      title: "Delete the account (not offered)",
      ...parts,
      approvalDescribe: describeId({ id: DELETE_ACCOUNT }),
      error: Schema.Union([Failure, NotPossible, NeedsPersonApproval]),
      id: DELETE_ACCOUNT,
      input: takesOnly(Schema.Struct({ account })),
      onBehalf: "deletes_for_good",
      output: Done,
    })
);

/** What approval-gate would show the person deciding on it. */
export const describeDeleteAccount = describeContract(deleteAccount);
