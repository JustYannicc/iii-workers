/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The things SimpleLogin hands back, with the fields this worker stands behind, as SimpleLogin's
// own API names them. It sends more; whatever is not named here is dropped when an answer is
// decoded. Timestamps are Unix seconds.
import { Schema } from "effect";

import { service } from "./service.ts";

export const { account, Failure } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** SimpleLogin's ids are whole numbers. */
export const NumericId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** A page number; SimpleLogin's pages hold 20 and start at 0. */
export const page = optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  "Which page of 20, starting at 0; 0 unless given."
);

export const NextPage = Schema.NullOr(Schema.Int).annotate({
  description: "Pass as page to read the next 20; null when this was the last.",
});

/** SimpleLogin pages hold 20: a full page may have another after it. */
const PAGE_SIZE = 20;
export const nextPage = (current: number, count: number) =>
  count >= PAGE_SIZE ? current + 1 : null;

const SCHEME = /^https?:\/\//iu;
const urlOf = (site: string) =>
  URL.parse(SCHEME.test(site) ? site : `https://${site}`);

/**
 * Where an alias is used: a web address or its host name, such as https://www.example.com/join
 * or www.example.com. SimpleLogin remembers aliases by the exact host name.
 */
export const Site = Schema.String.check(
  Schema.isPattern(/^(?:https?:\/\/)?[A-Za-z0-9.-]+(?::\d+)?(?:[/?#].*)?$/iu),
  Schema.makeFilter((site) =>
    urlOf(site) === null ? "not a web address or host name" : true
  )
).annotate({
  description:
    "The website, as an address or a host name, such as https://www.example.com/signup or www.example.com.",
});

/** The host name SimpleLogin keys a site by: lowercase, no scheme, port or path. */
export const hostnameOf = (site: string) => urlOf(site)?.hostname ?? site;

/** The host name of a site when one is given. */
export const hostOf = (site: string | undefined) =>
  site === undefined ? undefined : hostnameOf(site);

/** How a random alias is made: two words and digits, or a UUID. */
export const AliasGenerator = Schema.Literals(["word", "uuid"]);

/** The kinds of alias a list can be narrowed to. */
export const AliasFilter = Schema.Literals(["pinned", "enabled", "disabled"]);
export type AliasFilter = typeof AliasFilter.Type;

/** What a function that only refuses would answer. */
export const Done = Schema.Struct({ done: Schema.Boolean });

const MailboxRef = Schema.Struct({
  email: Schema.String,
  id: Schema.Int,
});

export const Alias = Schema.Struct({
  creation_timestamp: Schema.Int,
  disable_pgp: Schema.Boolean,
  email: Schema.String.annotate({ description: "The alias address." }),
  enabled: Schema.Boolean.annotate({
    description: "Whether mail to it is forwarded; a disabled alias blocks it.",
  }),
  id: Schema.Int,
  latest_activity: Schema.NullOr(
    Schema.Struct({
      action: Schema.String.annotate({
        description: "forward, reply, block or bounced.",
      }),
      contact: Schema.Struct({
        email: Schema.String,
        name: Schema.NullOr(Schema.String),
        reverse_alias: Schema.String,
      }),
      timestamp: Schema.Int,
    })
  ),
  mailboxes: Schema.Array(MailboxRef).annotate({
    description: "The mailboxes its mail is forwarded to.",
  }),
  name: Schema.NullOr(Schema.String).annotate({
    description: "The display name it sends replies with.",
  }),
  nb_block: Schema.Int,
  nb_forward: Schema.Int,
  nb_reply: Schema.Int,
  note: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
  support_pgp: Schema.Boolean,
});
export type Alias = typeof Alias.Type;

export const Activity = Schema.Struct({
  action: Schema.String.annotate({
    description: "forward, reply, block or bounced.",
  }),
  from: Schema.String,
  reverse_alias: Schema.String,
  reverse_alias_address: Schema.String,
  timestamp: Schema.Int,
  to: Schema.String,
});

export const Contact = Schema.Struct({
  block_forward: Schema.Boolean.annotate({
    description: "Whether mail from this contact to the alias is blocked.",
  }),
  contact: Schema.String.annotate({
    description: "The other side's address, as SimpleLogin keeps it.",
  }),
  creation_timestamp: Schema.Int,
  id: Schema.Int,
  last_email_sent_timestamp: Schema.NullOr(Schema.Int),
  reverse_alias: Schema.String,
  reverse_alias_address: Schema.String.annotate({
    description:
      "Mail sent to this address from one of the alias's mailboxes goes to the contact, from the alias.",
  }),
});

export const Mailbox = Schema.Struct({
  creation_timestamp: Schema.optionalKey(Schema.Int),
  default: Schema.Boolean.annotate({
    description: "New aliases forward here unless told otherwise.",
  }),
  email: Schema.String,
  id: Schema.Int,
  nb_alias: Schema.optionalKey(Schema.Int),
  verified: Schema.Boolean,
});

export const Domain = Schema.Struct({
  catch_all: Schema.Boolean.annotate({
    description: "Whether mail to any address at it makes an alias on the fly.",
  }),
  creation_timestamp: Schema.Int,
  domain_name: Schema.String,
  id: Schema.Int,
  is_verified: Schema.Boolean,
  mailboxes: Schema.Array(MailboxRef),
  name: Schema.NullOr(Schema.String),
  nb_alias: Schema.Int,
  random_prefix_generation: Schema.Boolean,
});

export const Settings = Schema.Struct({
  alias_generator: AliasGenerator,
  notification: Schema.Boolean,
  random_alias_default_domain: Schema.String,
  random_alias_suffix: Schema.String,
  sender_format: Schema.String,
});

export const RandomDomain = Schema.Struct({
  domain: Schema.String,
  is_custom: Schema.Boolean,
});

export const Notification = Schema.Struct({
  created_at: Schema.String.annotate({
    description: "How long ago, as SimpleLogin words it: 2 minutes ago.",
  }),
  id: Schema.Int,
  message: Schema.String.annotate({ description: "HTML." }),
  read: Schema.Boolean,
  title: Schema.NullOr(Schema.String),
});

export const Suffix = Schema.Struct({
  is_custom: Schema.Boolean.annotate({
    description: "On one of the person's own domains.",
  }),
  is_premium: Schema.Boolean,
  suffix: Schema.String.annotate({
    description:
      "What follows the prefix, such as .cat@example.net or @example.com.",
  }),
});

export const Trash = Schema.Struct({
  aliases: Schema.Array(
    Schema.Struct({ alias: Schema.String, deletion_timestamp: Schema.Int })
  ),
});

export const UserInfo = Schema.Struct({
  can_create_reverse_alias: Schema.Boolean,
  email: Schema.String,
  in_trial: Schema.Boolean,
  is_premium: Schema.Boolean,
  max_alias_free_plan: Schema.Int,
  name: Schema.String,
  trial_end_timestamp: Schema.NullOr(Schema.Int),
});

export const Stats = Schema.Struct({
  nb_alias: Schema.Int,
  nb_block: Schema.Int,
  nb_forward: Schema.Int,
  nb_reply: Schema.Int,
});
