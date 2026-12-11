// Not built yet, about people and the account: licences, group access settings, domain
// verification, billing, recovery, support, and moving data out or in.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Done, Key, optional, reads, writes } from "../shared.ts";
import { NextPage, paging, refusing } from "./refusal.ts";

/** Licensing and Groups Settings name a user or group by address only. */
const Email = Key.check(Schema.isPattern(/@/u));
const Secret = Schema.String.check(
  Schema.isPattern(/^secret:\/\/[A-Za-z0-9_.-]+$/u)
);

const DomainName = Schema.String.check(
  Schema.isPattern(/^(?!\.+$)[A-Za-z0-9.-]+$/u)
).annotate({ description: "A domain name, such as example.com." });

export const listLicenses = defineFunction({
  ...reads,
  ...refusing(
    "Lists the Workspace licences of one product, optionally one plan or one user."
  ),
  id: "google-admin::licenses::list",
  input: Schema.Struct({
    account,
    ...paging(1000),
    product_id: Schema.String.annotate({
      description: "Google's product id, such as Google-Apps.",
    }),
    sku_id: Schema.optionalKey(
      Schema.String.annotate({
        description: "One plan, such as 1010020027 (Business Starter).",
      })
    ),
    user: Schema.optionalKey(
      Email.annotate({
        description:
          "Only this user's licence, by primary address; needs sku_id, since Google reads one user's licence per plan.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.user === undefined ||
        given.sku_id !== undefined ||
        "Give sku_id with user: Google reads one user's licence per plan."
    )
  ),
  output: Schema.Struct({
    licenses: Schema.Array(
      Schema.Struct({
        productId: Schema.String,
        skuId: Schema.String,
        skuName: optional,
        userId: Schema.String,
      })
    ),
    next_page_token: NextPage,
  }),
});

// Groups Settings speaks booleans as the text "true" and "false".
const Flag = Schema.Literals(["true", "false"]);
const GroupSettings = Schema.Struct({
  allowExternalMembers: Schema.optionalKey(Flag),
  messageModerationLevel: optional,
  whoCanContactOwner: optional,
  whoCanJoin: optional,
  whoCanPostMessage: optional,
  whoCanViewGroup: optional,
  whoCanViewMembership: optional,
});

export const updateGroupSettings = defineFunction({
  ...writes,
  ...refusing(
    "Changes a group's access settings: who can join, post, see members and contact owners, outside members, moderation. Fields left out stay as they are."
  ),
  id: "google-admin::groups::settings::update",
  input: Schema.Struct({
    account,
    changes: GroupSettings.annotate({
      description:
        "In Groups Settings' names and values (https://developers.google.com/workspace/admin/groups-settings/v1/reference/groups).",
    }),
    group: Email.annotate({
      description:
        "The group's address: Groups Settings knows a group by it only.",
    }),
  }),
  output: GroupSettings,
});

export const verifyDomain = defineFunction({
  ...writes,
  ...refusing(
    "Verifies that the Workspace owns a domain. Without a record in place yet, answers the token to put in DNS and leaves the domain unverified."
  ),
  id: "google-admin::domains::verify",
  input: Schema.Struct({
    account,
    domain: DomainName,
    method: Schema.optionalKey(
      Schema.Literals(["DNS_TXT", "DNS_CNAME"]).annotate({
        description: "How the token is placed; DNS_TXT unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    token: Schema.NullOr(Schema.String),
    verified: Schema.Boolean,
  }),
});

export const listSubscriptions = defineFunction({
  ...reads,
  ...refusing(
    "Lists the Workspace's subscriptions: plan, seats, renewal and billing state."
  ),
  id: "google-admin::subscriptions::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    subscriptions: Schema.Array(
      Schema.Struct({
        plan: Schema.String,
        renews_at: Schema.NullOr(Schema.String),
        seats: Schema.NullOr(Schema.Int),
        status: Schema.String,
      })
    ),
  }),
});

export const updateRecovery = defineFunction({
  ...writes,
  ...refusing(
    "Lets super admins recover their own account by email or phone, or stops it."
  ),
  id: "google-admin::recovery::update",
  input: Schema.Struct({ account, enabled: Schema.Boolean }),
  output: Done,
});

export const createSupportCase = defineFunction({
  ...writes,
  ...refusing("Opens a support case with Google about the Workspace."),
  id: "google-admin::support::create",
  input: Schema.Struct({
    account,
    description: Schema.String.check(Schema.isMinLength(1)),
    priority: Schema.optionalKey(Schema.Literals(["P1", "P2", "P3", "P4"])),
    product: Schema.optionalKey(
      Schema.String.annotate({ description: "Such as Gmail or Drive." })
    ),
    subject: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({ case_id: Schema.String }),
});

export const startDataExport = defineFunction({
  ...writes,
  ...refusing(
    "Starts an export of the whole organization's data; Google emails the super admins when it is ready."
  ),
  id: "google-admin::data-export::start",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ export_id: Schema.String }),
});

export const startDataMigration = defineFunction({
  ...writes,
  ...refusing(
    "Starts migrating mail, calendars or contacts into Workspace users from another provider."
  ),
  id: "google-admin::data-migration::start",
  input: Schema.Struct({
    account,
    credentials: Schema.optionalKey(
      Secret.annotate({
        description:
          "The source's admin or role-account password as secret://NAME in iii's secrets worker; Microsoft 365 and Google Workspace sources are authorised by a sign-in instead.",
      })
    ),
    data: Schema.Array(Schema.Literals(["mail", "calendar", "contacts"])).check(
      Schema.isMinLength(1)
    ),
    from_date: Schema.optionalKey(
      Schema.String.annotate({
        description: "Only data from this day, YYYY-MM-DD.",
      })
    ),
    server: Schema.optionalKey(
      Schema.String.annotate({
        description: "The source server, such as an IMAP or Exchange address.",
      })
    ),
    source: Schema.Literals([
      "google_workspace",
      "microsoft_exchange",
      "microsoft_365",
      "imap",
    ]),
    users: Schema.Array(
      Schema.Struct({
        from: Schema.String.annotate({
          description: "The user at the source.",
        }),
        password: Schema.optionalKey(
          Secret.annotate({
            description:
              "For IMAP without a role account: this user's password as secret://NAME.",
          })
        ),
        to: Key.annotate({ description: "The Workspace user it goes to." }),
      })
    ).check(Schema.isMinLength(1)),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.source !== "imap" ||
        given.data.every((each) => each === "mail") ||
        "IMAP carries mail only."
    )
  ),
  output: Schema.Struct({ migration_id: Schema.String }),
});
