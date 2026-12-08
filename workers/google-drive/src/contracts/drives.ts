// Shared drives.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  Deleted,
  Failure,
  Id,
  NextPage,
  PageInput,
} from "./common.ts";

export const SharedDrive = Schema.Struct({
  color: Schema.NullOr(Schema.String).annotate({ description: "As #RRGGBB." }),
  created_at: Schema.NullOr(Schema.String),
  hidden: Schema.Boolean,
  id: Schema.String,
  name: Schema.String,
  restrictions: Schema.Struct({
    admin_managed: Schema.Boolean.annotate({
      description: "Only administrators change these restrictions.",
    }),
    copy_requires_writer: Schema.Boolean.annotate({
      description: "Commenters and viewers cannot download, print or copy.",
    }),
    domain_users_only: Schema.Boolean.annotate({
      description: "Only people of the Workspace domain may be given access.",
    }),
    members_only: Schema.Boolean.annotate({
      description: "Only members of the shared drive may reach its files.",
    }),
    sharing_folders_requires_organizer: Schema.Boolean.annotate({
      description: "Only organizers share folders.",
    }),
  }),
  theme_id: Schema.NullOr(Schema.String),
});

const AsAdmin = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Act as an administrator of the Workspace domain, on every shared drive of the domain.",
  })
);

const DriveId = Id.annotate({ description: "The shared drive's id." });

export const listDrives = defineFunction({
  ...reads,
  description:
    "Lists the shared drives a Google account can see, optionally matching Drive's shared-drive search, such as name contains 'team'.",
  error: Failure,
  id: "google-drive::drives::list",
  input: Schema.Struct({
    account,
    as_admin: AsAdmin,
    query: Schema.optionalKey(Schema.String),
    ...PageInput(100, "10"),
  }),
  output: Schema.Struct({
    drives: Schema.Array(SharedDrive),
    next_page_token: NextPage,
  }),
});

export const getDrive = defineFunction({
  ...reads,
  description: "Reads one shared drive.",
  error: Failure,
  id: "google-drive::drives::get",
  input: Schema.Struct({ account, as_admin: AsAdmin, id: DriveId }),
  output: SharedDrive,
});

export const createDrive = defineFunction({
  ...writes,
  description:
    "Creates a shared drive. Pass the same request_id when trying again, so a retry cannot make a second one.",
  error: Failure,
  id: "google-drive::drives::create",
  input: Schema.Struct({
    account,
    name: Schema.NonEmptyString,
    request_id: Schema.optionalKey(
      Id.annotate({
        description: "Any unique id, such as a UUID; a new one unless given.",
      })
    ),
  }),
  output: SharedDrive,
});

export const updateDrive = defineFunction({
  ...writes,
  description:
    "Renames a shared drive, changes its color or theme, or changes its restrictions: who may be given access, whether viewers may download, who shares folders.",
  error: Failure,
  id: "google-drive::drives::update",
  input: Schema.Struct({
    account,
    as_admin: AsAdmin,
    color: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u))
    ),
    id: DriveId,
    name: Schema.optionalKey(Schema.NonEmptyString),
    restrictions: Schema.optionalKey(
      Schema.Struct({
        admin_managed: Schema.optionalKey(Schema.Boolean),
        copy_requires_writer: Schema.optionalKey(Schema.Boolean),
        domain_users_only: Schema.optionalKey(Schema.Boolean),
        members_only: Schema.optionalKey(Schema.Boolean),
        sharing_folders_requires_organizer: Schema.optionalKey(Schema.Boolean),
      })
    ),
    theme_id: Schema.optionalKey(Schema.String),
  }),
  output: SharedDrive,
});

export const deleteDrive = defineFunction({
  ...writes,
  description:
    "Deletes a shared drive for good. Drive refuses one that still holds files unless with_items is true, which deletes them too and needs as_admin.",
  error: Failure,
  id: "google-drive::drives::delete",
  input: Schema.Struct({
    account,
    as_admin: AsAdmin,
    id: DriveId,
    with_items: Schema.optionalKey(Schema.Boolean),
  }),
  output: Deleted,
});

export const hideDrive = defineFunction({
  ...writes,
  description: "Hides a shared drive from the account's default view.",
  error: Failure,
  id: "google-drive::drives::hide",
  input: Schema.Struct({ account, id: DriveId }),
  output: SharedDrive,
});

export const unhideDrive = defineFunction({
  ...writes,
  description:
    "Shows a hidden shared drive in the account's default view again.",
  error: Failure,
  id: "google-drive::drives::unhide",
  input: Schema.Struct({ account, id: DriveId }),
  output: SharedDrive,
});
