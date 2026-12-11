/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What only the person does in SimpleLogin: it hands over, changes or ends the account, or spends
// money. Each has a function anyway, so an agent that reaches for it learns why and where the
// person does it; it always fails with NotPossible and sends nothing.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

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
  }) => C
) =>
  Object.assign(
    make({
      description: `${does} An agent never does this, so it always fails with NotPossible: ${why.reason}`,
      error: Schema.Union([Failure, NotPossible]),
    }),
    { why }
  );

const THE_PERSON =
  "it hands over, changes or ends the account itself, which only the person does, on SimpleLogin's own pages.";

const accountAction = (
  id: string,
  does: string,
  capability: string,
  reason = THE_PERSON
) =>
  impossible(does, { capability, reason }, (parts) =>
    defineFunction({
      ...parts,
      id,
      input: Schema.Struct({ account }),
      output: Done,
    })
  );

export const changePassword = accountAction(
  "simplelogin::account::password",
  "Changes the SimpleLogin account's password.",
  "Changing the password"
);

export const twoFactor = accountAction(
  "simplelogin::account::two-factor",
  "Turns two-factor sign-in or security keys on or off, or shows recovery codes.",
  "Two-factor sign-in"
);

export const createApiKey = accountAction(
  "simplelogin::account::api-key",
  "Makes a new API key for the account.",
  "Making an API key",
  `${THE_PERSON} A key is linked to this engine once, through connect's page.`
);

export const deleteAccount = accountAction(
  "simplelogin::account::delete",
  "Deletes the SimpleLogin account and every alias in it.",
  "Deleting the account"
);

export const upgradePlan = accountAction(
  "simplelogin::account::upgrade",
  "Buys or changes the SimpleLogin plan.",
  "Paying for a plan",
  "payment details never pass through an agent; the person upgrades on SimpleLogin's (Proton's) own checkout."
);
