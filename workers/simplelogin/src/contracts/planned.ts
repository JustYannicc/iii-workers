/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person does in SimpleLogin's own app that this worker cannot do yet: what its API has no
// endpoint for, and hearing about changes, which waits on polling. Each has its function already,
// under the name it will keep, so an agent that reaches for it learns why and the route planned
// rather than finding nothing. It fails with NotOffered and sends nothing.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { account, Failure, NumericId, optional, Done } from "../shapes.ts";

/** Something SimpleLogin's API does not do; the route that will. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not possible yet: ${this.reason} Planned route: ${this.route}`;
  }
}

export interface Plan {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

const WEB_ONLY =
  "SimpleLogin does it only on its web pages; its API has no endpoint for it.";
const BROWSER =
  "iii's browser worker on SimpleLogin's pages, signed in as the account through connect's signed-in web sessions.";

const planned = <C extends object>(
  does: string,
  plan: Plan,
  make: (parts: {
    description: string;
    error: Schema.Union<readonly [typeof Failure, typeof NotOffered]>;
    onBehalf: "nobody_else";
    refuses: string;
  }) => C
) =>
  Object.assign(
    make({
      description: `${does} Not possible yet: ${plan.reason} It fails with NotOffered, naming the planned route.`,
      error: Schema.Union([Failure, NotOffered]),
      // Each changes only the person's own account; none can act until its route is built.
      onBehalf: "nobody_else",
      refuses: `${plan.reason} Planned route: ${plan.route}`,
    }),
    { plan }
  );

export const createDomain = planned(
  "Adds a domain of the person's own, or a SimpleLogin subdomain, for aliases, and checks its DNS records.",
  {
    capability: "Adding a custom domain or subdomain",
    reason: WEB_ONLY,
    route: BROWSER,
  },
  (parts) =>
    defineFunction({
      title: "Add a domain (not offered)",
      ...parts,
      id: "simplelogin::domains::create",
      input: takesOnly(
        Schema.Struct({
          account,
          domain: Schema.NonEmptyString.annotate({
            description:
              "The domain, such as example.com, or a subdomain's name.",
          }),
          subdomain: optional(
            Schema.Boolean,
            "A subdomain of a SimpleLogin domain rather than one of the person's own."
          ),
        })
      ),
      output: Schema.Struct({ id: Schema.Int, is_verified: Schema.Boolean }),
    })
);

export const createDirectory = planned(
  "Makes a directory: a prefix under which any address (directory/anything@…) becomes an alias on the fly.",
  { capability: "Directories", reason: WEB_ONLY, route: BROWSER },
  (parts) =>
    defineFunction({
      title: "Create a directory (not offered)",
      ...parts,
      id: "simplelogin::directories::create",
      input: takesOnly(
        Schema.Struct({
          account,
          mailbox_ids: optional(
            Schema.NonEmptyArray(NumericId),
            "Where its aliases forward to."
          ),
          name: Schema.NonEmptyString,
        })
      ),
      output: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    })
);

export const setMailboxPgp = planned(
  "Gives a mailbox a PGP public key, so mail forwarded to it is encrypted, or removes it.",
  { capability: "A mailbox's PGP key", reason: WEB_ONLY, route: BROWSER },
  (parts) =>
    defineFunction({
      title: "Set a mailbox's PGP key (not offered)",
      ...parts,
      id: "simplelogin::mailboxes::set-pgp",
      input: takesOnly(
        Schema.Struct({
          account,
          id: NumericId,
          public_key: Schema.NullOr(Schema.String).annotate({
            description: "The armored public key; null removes it.",
          }),
        })
      ),
      output: Done,
    })
);

export const importAliases = planned(
  "Imports aliases from a CSV file, as SimpleLogin's settings page does.",
  { capability: "Importing aliases", reason: WEB_ONLY, route: BROWSER },
  (parts) =>
    defineFunction({
      title: "Import aliases (not offered)",
      ...parts,
      id: "simplelogin::aliases::import",
      input: takesOnly(
        Schema.Struct({
          account,
          csv: Schema.NonEmptyString.annotate({
            description: "The CSV, as SimpleLogin exports it.",
          }),
        })
      ),
      output: Done,
    })
);
