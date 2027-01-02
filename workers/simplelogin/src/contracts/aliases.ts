// Aliases and their contacts. A contact's reverse alias is how mail goes out as an alias: sent
// from one of the alias's mailboxes to the reverse alias, it reaches the contact from the alias.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  approvalLine,
  asked,
  exact,
  line,
  takesOnly,
} from "person-approval/line";

import {
  account,
  Activity,
  AliasFilter,
  AliasGenerator,
  Alias,
  Contact,
  Failure,
  NextPage,
  NumericId,
  optional,
  page,
  Site,
  Suffix,
} from "../shapes.ts";
import { ApprovedFailure } from "./deletions.ts";

const ById = Schema.Struct({ account, id: NumericId });
const note = optional(
  Schema.String,
  "A note on the alias, such as what it was made for."
);
const mode = optional(
  AliasGenerator,
  "word (two words and digits) or uuid; the account's own setting unless given. When the account's \"include website in one-click alias\" setting is on and a site is given, SimpleLogin names it after the site instead."
);

export const listAliases = defineFunction({
  title: "List aliases",
  description:
    "Lists or searches a SimpleLogin account's aliases 20 at a time, pinned ones first, then by latest activity: every alias, or only pinned, enabled or disabled ones, or those whose address, note or name matches query.",
  error: Failure,
  id: "simplelogin::aliases::list",
  input: Schema.Struct({
    account,
    only: optional(
      AliasFilter,
      "Only aliases of one kind; every alias unless given."
    ),
    page,
    query: optional(
      Schema.NonEmptyString,
      "Words to search the aliases' addresses, notes and names for."
    ),
  }),
  output: Schema.Struct({ aliases: Schema.Array(Alias), next_page: NextPage }),
  readOnly: true,
});

export const getAlias = defineFunction({
  title: "Show an alias",
  description: "Reads one SimpleLogin alias by its id.",
  error: Failure,
  id: "simplelogin::aliases::get",
  input: ById,
  output: Alias,
  readOnly: true,
});

export const aliasOptions = defineFunction({
  title: "List what a new alias can be",
  description:
    "What a new alias could be: whether the account may make one, the suffixes a custom alias can end with, a prefix suggested from the site, and the alias already used on that site, if any.",
  error: Failure,
  id: "simplelogin::aliases::options",
  input: Schema.Struct({
    account,
    site: Schema.optionalKey(Site),
  }),
  output: Schema.Struct({
    can_create: Schema.Boolean,
    existing: Schema.NullOr(Schema.String).annotate({
      description:
        "The alias last used on the site; null when none or no site was given.",
    }),
    prefix_suggestion: Schema.String,
    suffixes: Schema.Array(Suffix),
  }),
  readOnly: true,
});

export const aliasActivity = defineFunction({
  title: "Show what an alias received",
  description:
    "Lists what happened on one alias, newest first, 20 at a time: mail forwarded, replied to, blocked or bounced, with whom.",
  error: Failure,
  id: "simplelogin::aliases::activity",
  input: Schema.Struct({ account, id: NumericId, page }),
  output: Schema.Struct({
    activities: Schema.Array(Activity),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const aliasForSite = defineFunction({
  title: "Get an alias for a website",
  description:
    "The alias for a website, in one step: the one already used there if there is one, else a new random alias remembered for that site. Use it when signing up somewhere.",
  error: Failure,
  id: "simplelogin::aliases::for-site",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      mode,
      note: optional(
        Schema.String,
        "A note for the alias if one is made; unchanged on an existing one."
      ),
      site: Site,
    })
  ),
  output: Schema.Struct({
    alias: Alias,
    created: Schema.Boolean.annotate({
      description:
        "true when this call made it; false when it was already used on the site.",
    }),
  }),
});

export const createRandomAlias = defineFunction({
  title: "Create a random alias",
  description:
    "Makes a new random SimpleLogin alias forwarding to the default mailbox. With site, SimpleLogin remembers it for that website.",
  error: Failure,
  id: "simplelogin::aliases::create-random",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      mode,
      note,
      site: Schema.optionalKey(Site),
    })
  ),
  output: Alias,
});

export const createCustomAlias = defineFunction({
  title: "Create an alias of your choice",
  description:
    "Makes a SimpleLogin alias with a chosen prefix and one of the suffixes simplelogin::aliases::options lists, forwarding to the given mailboxes or the default one.",
  error: Failure,
  id: "simplelogin::aliases::create-custom",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      mailbox_ids: optional(
        Schema.NonEmptyArray(NumericId),
        "The mailboxes to forward to; the default mailbox unless given."
      ),
      name: optional(Schema.String, "The display name replies are sent with."),
      note,
      prefix: Schema.String.check(Schema.isPattern(/^[a-z0-9._-]+$/u)).annotate(
        {
          description:
            "The first part, lowercase letters, digits, dots, dashes and underscores.",
        }
      ),
      site: Schema.optionalKey(Site),
      suffix: Schema.NonEmptyString.annotate({
        description:
          "One of the suffixes simplelogin::aliases::options lists, such as .cat@example.net.",
      }),
    })
  ),
  output: Alias,
});

export const updateAlias = defineFunction({
  title: "Change an alias",
  description:
    "Changes an alias's note, display name, pin, PGP, or which mailboxes receive its mail. Only the fields given change.",
  error: Failure,
  id: "simplelogin::aliases::update",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      disable_pgp: optional(
        Schema.Boolean,
        "Turn PGP off for this alias even if its mailbox has a key."
      ),
      id: NumericId,
      mailbox_ids: optional(
        Schema.NonEmptyArray(NumericId),
        "The mailboxes that receive its mail, replacing the current ones."
      ),
      name: optional(
        Schema.NullOr(Schema.String),
        "The display name; null removes it."
      ),
      note: optional(
        Schema.NullOr(Schema.String),
        "The note; null removes it."
      ),
      pinned: optional(Schema.Boolean, "Pin it to the top of the list."),
    })
  ),
  output: Alias,
});

export const setAliasEnabled = defineFunction({
  title: "Turn an alias on or off",
  description:
    "Turns an alias on (mail is forwarded) or off (mail to it is blocked). Doing it twice changes nothing.",
  error: Failure,
  id: "simplelogin::aliases::set-enabled",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({ account, enabled: Schema.Boolean, id: NumericId })
  ),
  output: Schema.Struct({ enabled: Schema.Boolean, id: Schema.Int }),
});

const DELETE_ALIAS = "simplelogin::aliases::delete";

// Whether SimpleLogin keeps a deleted alias for 30 days or deletes it at once is the person's own
// setting there, which its API does not say: so it asks as a deletion for good. One on a domain or
// subdomain of the person's own always goes at once. SimpleLogin puts its address on a list of that
// domain and makes no alias of it again, until the person takes it off the list on its website; an
// address on one of SimpleLogin's own domains is never made again.
const DeleteAliasInput = Schema.Struct({
  ...ById.fields,
  email_now: Schema.NonEmptyString.annotate({
    description:
      "The alias address, as simplelogin::aliases::get gives it. The person approving reads it, and nothing is deleted when the id is another's.",
  }),
});

const deleteAliasLine = ({
  account: named,
  email_now,
  id,
}: typeof DeleteAliasInput.Type) =>
  approvalLine(
    line`Delete the SimpleLogin alias ${exact(email_now)}, maybe at once, on your own domain always. Mail to it bounces, nobody else ever gets it`,
    { account: named, id }
  );

/** The input of the change, held to the line the person reads. */
export const aliasDeletion = asked(DeleteAliasInput, deleteAliasLine);

export const deleteAlias = defineFunction({
  title: "Delete an alias",
  approvalDescribe: describeId({ id: DELETE_ALIAS }),
  description:
    "Deletes an alias, on the person's approval of exactly this call, which names its address: mail to it bounces, and nobody else ever gets the address. One on a domain of SimpleLogin's can be restored there for 30 days, unless the person set it to delete at once, and is never made again after that. One on a domain or subdomain of their own is gone at once, whatever they set: its address can only be made anew, as another alias, once they took it off that domain's list of deleted aliases (simplelogin::domains::trash) on SimpleLogin's website.",
  error: ApprovedFailure,
  id: DELETE_ALIAS,
  onBehalf: "deletes_for_good",
  input: aliasDeletion.input,
  output: Schema.Struct({ id: Schema.Int }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeDeleteAlias = describeContract({
  ...deleteAlias,
  input: aliasDeletion.described,
});

export const listContacts = defineFunction({
  title: "List an alias's contacts",
  description:
    "Lists who an alias has exchanged mail with, 20 at a time, each with the reverse alias to write to them from the alias and whether they are blocked.",
  error: Failure,
  id: "simplelogin::contacts::list",
  input: Schema.Struct({ account, alias_id: NumericId, page }),
  output: Schema.Struct({
    contacts: Schema.Array(Contact),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const createContact = defineFunction({
  title: "Add a contact to an alias",
  description:
    "Adds someone as a contact of an alias, so mail can go to them from the alias: send it from one of the alias's mailboxes (email::send, gmail) to the reverse_alias_address returned. An existing contact is returned as it is.",
  error: Failure,
  id: "simplelogin::contacts::create",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      alias_id: NumericId,
      contact: Schema.NonEmptyString.annotate({
        description:
          "Their address, optionally with a name: Jane Doe <jane@example.com>.",
      }),
    })
  ),
  output: Schema.Struct({
    contact: Contact,
    existed: Schema.Boolean,
  }),
});

export const setContactBlocked = defineFunction({
  title: "Block or unblock a contact",
  description:
    "Blocks or unblocks mail from one contact to its alias. Doing it twice changes nothing.",
  error: Failure,
  id: "simplelogin::contacts::set-blocked",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({ account, blocked: Schema.Boolean, id: NumericId })
  ),
  output: Schema.Struct({ blocked: Schema.Boolean, id: Schema.Int }),
});

const DELETE_CONTACT = "simplelogin::contacts::delete";

const DeleteContactInput = Schema.Struct({
  ...ById.fields,
  alias_id: NumericId.annotate({
    description: "The alias it is a contact of.",
  }),
  alias_now: Schema.NonEmptyString.annotate({
    description:
      "That alias's address, as simplelogin::aliases::get gives it. The person approving reads it, and nothing is removed when alias_id is another's.",
  }),
  contact_now: Schema.NonEmptyString.annotate({
    description:
      "The contact's address, as contact of simplelogin::contacts::list gives it. The person approving reads it, and nothing is removed when the id is another's.",
  }),
});

const deleteContactLine = ({
  account: named,
  alias_now,
  contact_now,
  id,
}: typeof DeleteContactInput.Type) =>
  approvalLine(
    line`Remove the contact ${exact(contact_now)} from the SimpleLogin alias ${exact(alias_now)}: the address you write to them through stops working for good`,
    { account: named, id }
  );

/** The input of the change, held to the line the person reads. */
export const contactDeletion = asked(DeleteContactInput, deleteContactLine);

export const deleteContact = defineFunction({
  title: "Remove a contact from an alias",
  approvalDescribe: describeId({ id: DELETE_CONTACT }),
  description:
    "Removes a contact from its alias, on the person's approval of exactly this call, which names them. Their reverse alias stops working for good: adding them again makes another one.",
  error: ApprovedFailure,
  id: DELETE_CONTACT,
  onBehalf: "deletes_for_good",
  input: contactDeletion.input,
  output: Schema.Struct({ id: Schema.Int }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeDeleteContact = describeContract({
  ...deleteContact,
  input: contactDeletion.described,
});
