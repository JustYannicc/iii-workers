/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person does in GitLab that no route will do for an agent: changing the account's
// password, its two-factor sign-in, signing in. Each has a function anyway, so an agent that
// reaches for it learns why and where the person does it, rather than finding nothing; it always
// fails with NotPossible.
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { fitted, quoted } from "../words.ts";
import { refused } from "./asking.ts";
import { account, Failure, optional } from "./shapes.ts";

/**
 * Something a person does in GitLab that no route will do for an agent: it hands over or changes
 * the account itself. The function stands so an agent sees why, and where the person does it.
 */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

/** Why each of these cannot be done, for its handler. */
export interface Impossible {
  readonly capability: string;
  readonly reason: string;
}

const IN_GITLAB =
  "it hands over or changes the account itself, which only the person may do, on GitLab's own pages (Edit profile → Password, or Account).";

const never = (does: string, why: Impossible) =>
  `${does} An agent never does this, so it always fails with NotPossible: ${why.reason}`;

/**
 * How the person's own account is signed in to: whoever changes it holds the account, so no
 * approval of one call bounds it.
 */
const account_itself = {
  error: Schema.Union([Failure, NeedsPersonApproval, NotPossible]),
  onBehalf: "administers",
  refuses:
    "it changes how the account itself is signed in to, which only the person does, on GitLab's own pages",
} as const;

export const PASSWORD: Impossible = {
  capability: "Changing the account's password",
  reason: IN_GITLAB,
};
export const { contract: changePassword, describe: describeChangePassword } =
  refused({
    title: "Change your password (not offered)",
    ...account_itself,
    description: never("Changes the GitLab account's password.", PASSWORD),
    id: "gitlab::user::password",
    input: Schema.Struct({ account }),
    line: ({ account: as }) =>
      fitted(() => "Change the password of the GitLab account itself", as),
    output: Schema.Struct({ changed: Schema.Boolean }),
  });

export const TWO_FACTOR: Impossible = {
  capability: "Two-factor sign-in and recovery codes",
  reason: IN_GITLAB,
};
const TWO_FACTOR_DOES = {
  disable: "Turn two-factor sign-in off for the GitLab account itself",
  enable: "Turn two-factor sign-in on for the GitLab account itself",
  "recovery-codes": "Show the recovery codes of the GitLab account itself",
} as const;
export const { contract: twoFactor, describe: describeTwoFactor } = refused({
  title: "Change two-factor sign-in (not offered)",
  ...account_itself,
  description: never(
    "Turns two-factor sign-in on or off for the GitLab account, or shows its recovery codes.",
    TWO_FACTOR
  ),
  id: "gitlab::user::two-factor",
  input: Schema.Struct({
    account,
    action: Schema.Literals(["enable", "disable", "recovery-codes"]),
  }),
  line: ({ account: as, action }) => fitted(() => TWO_FACTOR_DOES[action], as),
  output: Schema.Struct({ done: Schema.Boolean }),
});

export const SIGN_IN: Impossible = {
  capability: "Signing in and single sign-on",
  reason: `${IN_GITLAB} Connecting the account to this engine is done on connect's page, once, by the person.`,
};
export const { contract: signIn, describe: describeSignIn } = refused({
  title: "Change how you sign in (not offered)",
  ...account_itself,
  description: never(
    "Signs in to GitLab as the account, or links or unlinks a single sign-on identity.",
    SIGN_IN
  ),
  id: "gitlab::user::sign-in",
  input: Schema.Struct({
    account,
    provider: optional(
      Schema.NonEmptyString,
      "A single sign-on provider to link or unlink."
    ),
  }),
  line: ({ account: as, provider }) =>
    fitted(
      (most) =>
        provider === undefined
          ? "Sign in to GitLab as the account"
          : `Link or unlink the sign-in ${quoted(provider, most)} of the GitLab account itself`,
      as
    ),
  output: Schema.Struct({ done: Schema.Boolean }),
});
