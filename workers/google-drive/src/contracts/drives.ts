// Shared drives.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, change } from "google-suite/asking";
import { between } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import { approvalLine, exact, line, nothing, own } from "person-approval/line";

import {
  account,
  Deleted,
  Failure,
  Fingerprint,
  Id,
  NextPage,
  PageInput,
  ReadFailure,
  whenKnown,
} from "./common.ts";

export const ApiSharedDrive = Schema.Struct({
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
});

// Writes still answer ApiSharedDrive, including the restrictions read before a change.
export const SharedDrive = Schema.Struct({
  id: whenKnown(Schema.String, "The shared drive's id."),
  name: whenKnown(Schema.String, "The shared drive's name."),
  color: whenKnown(Schema.String, "The colour as #RRGGBB."),
  created_at: whenKnown(Schema.String, "When the drive was created."),
  hidden: whenKnown(Schema.Boolean, "Hidden from the default view."),
  restrictions: Schema.Struct({
    admin_managed: whenKnown(
      Schema.Boolean,
      "Only administrators change these restrictions."
    ),
    copy_requires_writer: whenKnown(
      Schema.Boolean,
      "Commenters and viewers cannot download, print or copy."
    ),
    domain_users_only: whenKnown(
      Schema.Boolean,
      "Only people of the Workspace domain may be given access."
    ),
    members_only: whenKnown(
      Schema.Boolean,
      "Only members of the shared drive may reach its files."
    ),
    sharing_folders_requires_organizer: whenKnown(
      Schema.Boolean,
      "Only organizers share folders."
    ),
  }),
});

const AsAdmin = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Act as an administrator of the Workspace domain, on every shared drive of the domain.",
  })
);

const DriveId = Id.annotate({ description: "The shared drive's id." });

export const listDrives = defineFunction({
  title: "List shared drives",
  ...reads,
  description:
    "Lists the shared drives a Google account can see, optionally matching Drive's shared-drive search, such as name contains 'team'.",
  error: ReadFailure,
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
  title: "Show a shared drive",
  ...reads,
  description: "Reads one shared drive.",
  error: ReadFailure,
  id: "google-drive::drives::get",
  input: Schema.Struct({ account, as_admin: AsAdmin, id: DriveId }),
  output: SharedDrive,
});

export const createDrive = change({
  title: "Create a shared drive",
  description:
    "Creates a shared drive, with the account as its only member. Pass the same request_id when trying again, so a retry cannot make a second one.",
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
  output: ApiSharedDrive,
});

const color = Schema.optionalKey(
  Schema.String.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u))
);
const name = Schema.optionalKey(Schema.NonEmptyString);

export const updateDrive = change({
  title: "Change a shared drive",
  description:
    "Renames a shared drive or changes its color, for everyone in it, and answers how it was in before. Its restrictions, a theme, and acting as an administrator are google-drive::drives::update-any, which asks the person.",
  error: Failure,
  id: "google-drive::drives::update",
  input: Schema.Struct({ account, color, id: DriveId, name }).check(
    Schema.makeFilter(
      (input) =>
        input.color !== undefined ||
        input.name !== undefined ||
        "give name or color"
    )
  ),
  output: Schema.Struct({
    ...ApiSharedDrive.fields,
    before: Schema.Struct({
      color: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name,
    }).annotate({
      description: "What this call changed, as it was, to set it back with.",
    }),
  }),
});

const Restrictions = Schema.Struct({
  admin_managed: Schema.optionalKey(Schema.Boolean),
  copy_requires_writer: Schema.optionalKey(Schema.Boolean),
  domain_users_only: Schema.optionalKey(Schema.Boolean),
  members_only: Schema.optionalKey(Schema.Boolean),
  sharing_folders_requires_organizer: Schema.optionalKey(Schema.Boolean),
});

const named = {
  account,
  as_admin: AsAdmin,
  id: DriveId,
  name_now: Schema.NonEmptyString.annotate({
    description:
      "The shared drive's name as google-drive::drives::get gives it, for the person approving the call. Another one is refused.",
  }),
};
const asAdmin = (input: { readonly as_admin?: boolean }) =>
  input.as_admin === true
    ? line`, as an administrator of the organisation`
    : nothing;

/** What each restriction means for the people in the drive, set and lifted. */
const RULES = [
  [
    "admin_managed",
    "only administrators may change its rules",
    "its managers may change its rules",
  ],
  [
    "copy_requires_writer",
    "commenters and viewers may not download, print or copy",
    "everyone who has its files may download, print and copy them, but for files with a limit of their own",
  ],
  [
    "domain_users_only",
    "nobody outside the organisation may have access, who has it loses it",
    "people outside the organisation may be given access, and whoever had it before gets it back",
  ],
  [
    "members_only",
    "only its members may open its files, others lose them",
    "people who are not members may be given its files, and whoever had them before gets them back",
  ],
  [
    "sharing_folders_requires_organizer",
    "only its managers may share folders",
    "content managers may share folders",
  ],
] as const;

export const { contract: updateAnyDrive, describe: describeUpdateAnyDrive } =
  asking({
    title: "Change who may do what in a shared drive",
    description:
      "Changes a shared drive's restrictions (who may be given access, whether viewers may download, who shares folders) or its theme, or changes one as an administrator of the Workspace domain.",
    error: Failure,
    id: "google-drive::drives::update-any",
    input: Schema.Struct({
      ...named,
      color,
      name,
      restrictions: Schema.optionalKey(Restrictions),
      theme_id: Schema.optionalKey(Schema.String),
    }).check(
      Schema.makeFilter((input) => {
        const rules = Object.keys(input.restrictions ?? {}).length;
        if (input.color !== undefined && input.theme_id !== undefined) {
          return "a theme brings its own color: give color or theme_id";
        }
        return rules > 0 ||
          [input.color, input.name, input.theme_id].some(
            (each) => each !== undefined
          )
          ? true
          : "give restrictions, theme_id, name or color";
      })
    ),
    line: (input) => {
      const does = [
        ...(input.name === undefined
          ? []
          : [line`call it ${exact(input.name)}`]),
        ...(input.color === undefined
          ? []
          : [line`make it ${exact(input.color)}`]),
        ...(input.theme_id === undefined
          ? []
          : [
              line`give it the theme ${exact(input.theme_id)}; its old look is lost`,
            ]),
        ...RULES.flatMap(([rule, on, off]) => {
          const set = input.restrictions?.[rule];
          return set === undefined ? [] : [own(set ? on : off)];
        }),
      ];
      return approvalLine(
        line`Shared drive ${exact(input.name_now)}${asAdmin(input)}: ${between(does, line`; `)}`,
        { account: input.account }
      );
    },
    output: ApiSharedDrive,
  });

/** Drive wants it empty but for the bin, and says nothing of what is there. */
const withItsBin = (files: number | undefined) => {
  if (files === undefined) {
    return line` and EVERY FILE in its bin`;
  }
  if (files === 0) {
    return line`, which is empty`;
  }
  return line` and the ${files === 1 ? line`one file` : line`${files} files`} in its bin`;
};

export const { contract: deleteDrive, describe: describeDeleteDrive } = asking({
  title: "Delete a shared drive",
  description:
    "Deletes a shared drive for good, for everyone in it. Drive refuses one that still holds files outside its bin unless with_items is true, which deletes them too and needs as_admin. What is in its bin goes either way.",
  error: Failure,
  id: "google-drive::drives::delete",
  input: Schema.Struct({
    ...named,
    bin_fingerprint: Schema.optionalKey(
      Fingerprint.annotate({
        description:
          "With files_in_bin: the fingerprint of the same answer. When other files are in the bin by then, nothing is deleted.",
      })
    ),
    files_in_bin: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "How many files are in its bin, as google-drive::files::empty-trash::preview gives them with drive_id; another number is refused. Not with as_admin, which need not see them.",
      })
    ),
    with_items: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter(
      (input) =>
        input.with_items !== true ||
        input.as_admin === true ||
        "with_items needs as_admin true"
    ),
    Schema.makeFilter(
      (input) =>
        ((input.files_in_bin === undefined) === (input.as_admin === true) &&
          (input.bin_fingerprint === undefined) ===
            (input.files_in_bin === undefined)) ||
        "files_in_bin and bin_fingerprint are given unless as_admin is true"
    )
  ),
  line: (input) =>
    approvalLine(
      line`DELETE FOR GOOD the shared drive ${exact(input.name_now)}${input.with_items === true ? line` with EVERY FILE in it, its bin included` : withItsBin(input.files_in_bin)}, for everyone in it${asAdmin(input)}`,
      { account: input.account }
    ),
  output: Deleted,
});

export const hideDrive = change({
  title: "Hide a shared drive",
  description: "Hides a shared drive from the account's default view.",
  error: Failure,
  id: "google-drive::drives::hide",
  input: Schema.Struct({ account, id: DriveId }),
  output: ApiSharedDrive,
});

export const unhideDrive = change({
  title: "Show a hidden shared drive",
  description:
    "Shows a hidden shared drive in the account's default view again.",
  error: Failure,
  id: "google-drive::drives::unhide",
  input: Schema.Struct({ account, id: DriveId }),
  output: ApiSharedDrive,
});
