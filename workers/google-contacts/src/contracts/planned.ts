// What a person can do in Google Contacts that Google's People API does not offer. Each has its
// function already, with the input and output it will have, and fails with NotOffered naming the
// route that will serve it, so the gap is visible to a caller instead of missing.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { Person } from "./person.ts";
import { account, ContactName, Failure, OtherContactName } from "./shared.ts";

/** Google's API does not offer this yet; `route` is how this worker will do it. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `Google's People API does not offer ${this.capability}; planned route: ${this.route}.`;
  }
}

const NO_API = "Google's People API does not offer it.";

const error = Schema.Union([Failure, NotOffered]);
const Limit = (most: number, fallback: number) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
      description: `Most to return, ${fallback} unless given.`,
    })
  );
const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token, with the same other inputs, to read the next page; null on the last page.",
});
const Names = <S extends Schema.Top>(name: S) =>
  Schema.Array(name).check(Schema.isMinLength(1), Schema.isMaxLength(500));

export const listTrash = defineFunction({
  title: "List deleted contacts (not offered)",
  ...reads,
  description:
    "Lists the contacts in Google Contacts' Trash, deleted in the last 30 days. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::trash::list",
  input: Schema.Struct({
    account,
    limit: Limit(1000, 100),
    page_token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(
      Schema.Struct({
        ...Person.fields,
        deleted_at: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

export const restoreTrash = defineFunction({
  title: "Restore a contact (not offered)",
  ...writes,
  description:
    "Restores contacts from Google Contacts' Trash. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::trash::restore",
  keeps: "It takes contacts out of the bin, and deletes none.",
  input: Schema.Struct({ account, resource_names: Names(ContactName) }),
  output: Schema.Struct({ restored: Schema.Array(ContactName) }),
  onBehalf: "nobody_else",
  refuses: NO_API,
});

export const emptyTrash = defineFunction({
  title: "Empty the trash (not offered)",
  ...writes,
  description:
    "Deletes contacts in the Trash forever, the ones named or all of them. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  approvalDescribe: describeId({ id: "google-contacts::trash::empty" }),
  error: Schema.Union([error, NeedsPersonApproval]),
  id: "google-contacts::trash::empty",
  input: Schema.Struct({
    account,
    resource_names: Schema.optionalKey(Names(ContactName)),
  }),
  output: Schema.Struct({ deleted: Schema.Int }),
  onBehalf: "deletes_for_good",
  refuses: NO_API,
});
export const describeEmptyTrash = describeContract(emptyTrash);

export const undoChanges = defineFunction({
  title: "Undo changes (not offered)",
  ...writes,
  description:
    "Puts every contact back as it was at a moment in the last 30 days, as Google Contacts' Undo changes does. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  approvalDescribe: describeId({ id: "google-contacts::changes::undo" }),
  error: Schema.Union([error, NeedsPersonApproval]),
  id: "google-contacts::changes::undo",
  input: Schema.Struct({
    account,
    to: Schema.String.check(
      Schema.isPattern(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u
      )
    ).annotate({
      description:
        "The moment to go back to, as an ISO time with its zone, such as 2026-12-01T09:00:00Z.",
    }),
  }),
  output: Schema.Struct({ undone_to: Schema.String }),
  onBehalf: "deletes_for_good",
  refuses: NO_API,
});
export const describeUndoChanges = describeContract(undoChanges);

export const contactHistory = defineFunction({
  title: "Show a contact's history (not offered)",
  ...reads,
  description:
    "Lists who changed a contact and when, as Google Contacts shows under History. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::people::history",
  input: Schema.Struct({
    account,
    limit: Limit(500, 50),
    resource_name: ContactName,
  }),
  output: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({
        at: Schema.String,
        by: Schema.NullOr(Schema.String),
        what: Schema.String,
      })
    ),
  }),
});

export const frequentPeople = defineFunction({
  title: "List frequent contacts (not offered)",
  ...reads,
  description:
    "Lists the people a person contacts most, as Google Contacts' Frequently contacted does. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::people::frequent",
  input: Schema.Struct({ account, limit: Limit(200, 20) }),
  output: Schema.Struct({ people: Schema.Array(Person) }),
});

export const deleteOtherContacts = defineFunction({
  title: "Delete collected people (not offered)",
  ...writes,
  description:
    "Deletes other contacts, people Google collected from mail. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  approvalDescribe: describeId({
    id: "google-contacts::other-contacts::delete",
  }),
  error: Schema.Union([error, NeedsPersonApproval]),
  id: "google-contacts::other-contacts::delete",
  input: Schema.Struct({ account, resource_names: Names(OtherContactName) }),
  output: Schema.Struct({ deleted: Schema.Array(OtherContactName) }),
  onBehalf: "deletes_for_good",
  refuses: NO_API,
});
export const describeDeleteOtherContacts =
  describeContract(deleteOtherContacts);

const Settings = Schema.Struct({
  name_format: Schema.Literals(["first_name_first", "last_name_first"]),
  save_from_interactions: Schema.Boolean.annotate({
    description:
      "Whether Google saves people the person interacts with as other contacts.",
  }),
  sort_by: Schema.Literals(["first_name", "last_name"]),
});

export const getSettings = defineFunction({
  title: "Show settings (not offered)",
  ...reads,
  description:
    "Reads Google Contacts' settings: how names are shown and sorted, and whether people one interacts with are saved. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::settings::get",
  input: Schema.Struct({ account }),
  output: Settings,
});

export const updateSettings = defineFunction({
  title: "Change settings (not offered)",
  ...writes,
  description:
    "Changes Google Contacts' settings. Not offered by Google's API yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::settings::update",
  input: Schema.Struct({
    account,
    name_format: Schema.optionalKey(Settings.fields.name_format),
    save_from_interactions: Schema.optionalKey(Schema.Boolean),
    sort_by: Schema.optionalKey(Settings.fields.sort_by),
  }),
  output: Settings,
  onBehalf: "nobody_else",
  refuses: NO_API,
});

const Email = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));

export const listDelegates = defineFunction({
  title: "List who manages contacts (not offered)",
  ...reads,
  description:
    "Lists who else may manage a Workspace account's contacts (contact delegation). Not offered by Google's API to a person yet: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::delegates::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ delegates: Schema.Array(Email) }),
});

export const addDelegate = defineFunction({
  title: "Share your contacts (not offered)",
  ...writes,
  description:
    "Lets another person of the same Workspace organization see, change and delete this account's contacts, its Other contacts too, where its administrator turned contact sharing on. A personal account has no delegates. Not offered by Google's API to a person yet: fails with NotOffered naming the planned route.",
  approvalDescribe: describeId({ id: "google-contacts::delegates::add" }),
  error: Schema.Union([error, NeedsPersonApproval]),
  id: "google-contacts::delegates::add",
  input: Schema.Struct({ account, email: Email }),
  output: Schema.Struct({ delegates: Schema.Array(Email) }),
  onBehalf: "sends",
  refuses: NO_API,
});
export const describeAddDelegate = describeContract(addDelegate);

export const removeDelegate = defineFunction({
  title: "Stop sharing contacts (not offered)",
  ...writes,
  description:
    "Stops another person managing this account's contacts. Not offered by Google's API to a person yet: fails with NotOffered naming the planned route.",
  approvalDescribe: describeId({ id: "google-contacts::delegates::remove" }),
  error: Schema.Union([error, NeedsPersonApproval]),
  id: "google-contacts::delegates::remove",
  input: Schema.Struct({ account, email: Email }),
  output: Schema.Struct({ delegates: Schema.Array(Email) }),
  onBehalf: "sends",
  refuses: NO_API,
});
export const describeRemoveDelegate = describeContract(removeDelegate);

export const getFileAs = defineFunction({
  title: "Show a contact's order (not offered)",
  ...reads,
  description:
    "Reads how a saved contact is filed (File as), which Google Contacts sorts by. Google's API neither reads nor writes it: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::file-as::get",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: Schema.Struct({ file_as: Schema.NullOr(Schema.String) }),
});

export const updateFileAs = defineFunction({
  title: "Change a contact's order (not offered)",
  ...writes,
  description:
    "Sets how a saved contact is filed (File as); null files it by name again. Google's API neither reads nor writes it: fails with NotOffered naming the planned route.",
  error,
  id: "google-contacts::file-as::update",
  input: Schema.Struct({
    account,
    file_as: Schema.NullOr(Schema.String),
    resource_name: ContactName,
  }),
  output: Schema.Struct({ file_as: Schema.NullOr(Schema.String) }),
  onBehalf: "nobody_else",
  refuses: NO_API,
});
