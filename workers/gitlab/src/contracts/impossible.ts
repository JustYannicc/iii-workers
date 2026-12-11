/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person does in GitLab that no route will do for an agent: changing the account's
// password, its two-factor sign-in, signing in. Each has a function anyway, so an agent that
// reaches for it learns why and where the person does it, rather than finding nothing; it always
// fails with NotPossible.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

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

const IN_GITLAB =
  "it hands over or changes the account itself, which only the person may do, on GitLab's own pages (Edit profile → Password, or Account).";

export const changePassword = impossible(
  "Changes the GitLab account's password.",
  { capability: "Changing the account's password", reason: IN_GITLAB },
  (parts) =>
    defineFunction({
      ...parts,
      id: "gitlab::user::password",
      input: Schema.Struct({ account }),
      output: Schema.Struct({ changed: Schema.Boolean }),
    })
);

export const twoFactor = impossible(
  "Turns two-factor sign-in on or off for the GitLab account, or shows its recovery codes.",
  { capability: "Two-factor sign-in and recovery codes", reason: IN_GITLAB },
  (parts) =>
    defineFunction({
      ...parts,
      id: "gitlab::user::two-factor",
      input: Schema.Struct({
        account,
        action: Schema.Literals(["enable", "disable", "recovery-codes"]),
      }),
      output: Schema.Struct({ done: Schema.Boolean }),
    })
);

export const signIn = impossible(
  "Signs in to GitLab as the account, or links or unlinks a single sign-on identity.",
  {
    capability: "Signing in and single sign-on",
    reason: `${IN_GITLAB} Connecting the account to this engine is connect's sign-in, which the person does once.`,
  },
  (parts) =>
    defineFunction({
      ...parts,
      id: "gitlab::user::sign-in",
      input: Schema.Struct({
        account,
        provider: optional(
          Schema.NonEmptyString,
          "A single sign-on provider to link or unlink."
        ),
      }),
      output: Schema.Struct({ done: Schema.Boolean }),
    })
);
