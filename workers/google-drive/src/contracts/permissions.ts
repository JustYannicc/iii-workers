// Who may do what with a file or shared drive, and the requests for access waiting on it.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking } from "google-suite/asking";
import { between, clearest } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import {
  address,
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  moment,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import {
  fileOf,
  is_drive,
  isFolder,
  Moment,
  onFile,
  sharedAs,
  Who,
  who,
  withAll,
} from "./asks.ts";
import {
  account,
  Deleted,
  Email,
  Failure,
  ReadFailure,
  FileId,
  Id,
  NextPage,
  PageInput,
} from "./common.ts";

export const Role = Schema.Literals([
  "reader",
  "commenter",
  "writer",
  "fileOrganizer",
  "organizer",
  "owner",
]);

export const Permission = Schema.Struct({
  allow_discovery: Schema.NullOr(Schema.Boolean).annotate({
    description: "For domain and anyone: whether it can be found by search.",
  }),
  display_name: Schema.NullOr(Schema.String),
  domain: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  expires_at: Schema.NullOr(Schema.String),
  id: Schema.String,
  pending_owner: Schema.Boolean,
  role: Schema.String,
  type: Schema.String.annotate({
    description: "user, group, domain or anyone.",
  }),
});

const On = FileId.annotate({ description: "The file or shared drive's id." });

export const listPermissions = defineFunction({
  title: "List who has access",
  ...reads,
  description:
    "Lists who may see, comment on or change a file or shared drive of a Google Drive account, and how; with published_view also who may answer a Google Form once it is published.",
  error: ReadFailure,
  id: "google-drive::permissions::list",
  input: Schema.Struct({
    account,
    file_id: On,
    ...PageInput(100, "100"),
    published_view: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true also lists permissions of a published view such as a form's responders. Google's tools cannot request this view.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    permissions: Schema.Array(
      Schema.Struct({
        ...Permission.fields,
        view: Schema.NullOr(Schema.String).annotate({
          description:
            "published: it is for the published view alone, as a form's responders are. metadata: for a folder with limited access, of which they see only that it is there. null for the file itself.",
        }),
      })
    ),
  }),
});

export const getPermission = defineFunction({
  title: "Show one person's access",
  ...reads,
  description: "Reads one permission of a file or shared drive.",
  error: ReadFailure,
  id: "google-drive::permissions::get",
  input: Schema.Struct({ account, file_id: On, id: Id }),
  output: Permission,
});

/**
 * What each role may do, as the person approving reads it. An editor may share it on by default.
 * https://support.google.com/drive/answer/2494822
 */
const MAY: ReadonlyMap<string, Said> = new Map([
  ["commenter", line`read and comment`],
  ["fileOrganizer", line`edit, share, move and delete (content manager)`],
  ["organizer", line`do everything, sharing included (manager)`],
  ["owner", line`do everything, as its owner`],
  ["reader", line`read`],
  ["writer", line`edit (and share unless forbidden)`],
]);
const may = (role: string) => MAY.get(role) ?? exact(role);

/** The file of a private Google account, whose owner Google lets give nothing away in one step. */
const PRIVATE = /@(?:gmail|googlemail)\.com$/iu;
const owner_now = Schema.optionalKey(
  Email.annotate({
    description:
      "With role owner: who owns it now, as google-drive::permissions::list gives them, for the person approving the call. Another one is refused.",
  })
);
/** Why a call that gives a file away is not taken as it is. */
const givesAway = (input: {
  readonly owner_now?: string;
  readonly role?: string;
}) => {
  if ((input.role === "owner") !== (input.owner_now !== undefined)) {
    return "owner_now goes with role owner, and only with it";
  }
  return input.owner_now !== undefined && PRIVATE.test(input.owner_now)
    ? "a private Google account cannot give a file away here: Google wants the new owner's consent first, so the person does it in Drive, under Share"
    : undefined;
};

/** What changes hands: of a folder only itself, since each file in it keeps its owner. */
const handedOver = (
  input: {
    readonly file_name: string;
    readonly mime_type: string;
    readonly owner_now?: string;
  },
  whom: Said,
  now = nothing
) =>
  line`GIVE AWAY ${fileOf(input)} of ${address(input.owner_now ?? "")} to ${whom}${now}, who then owns it${isFolder(input.mime_type) ? line`, not the files in it, but can edit them` : nothing}: only they can give it back`;

const until = (time: string | undefined) =>
  time === undefined ? nothing : line`, until ${moment(time)}`;

/** What is left where the line of a call has no room for all it names. */
const IN_DRIVE =
  "it names too much to show whole here: the person does it in Drive, under Share";

/** Who a permission is for. */
const WHOM = {
  anyone: () => line`ANYONE who has the link`,
  domain: ({ domain = "" }) => line`everyone at ${address(domain)}`,
  group: ({ email = "" }) => line`the group ${address(email)}`,
  user: ({ email = "" }) => address(email),
} satisfies Record<
  string,
  (input: { domain?: string; email?: string }) => Said
>;

export const {
  contract: createPermission,
  describe: describeCreatePermission,
} = asking({
  title: "Share a file",
  description:
    "Shares a file or shared drive of a Google Drive account: with a person or group by email, with a domain, or with anyone who has the link. Drive emails people and groups unless notify is false. Making someone owner needs transfer_ownership true, and only they can give it back.",
  error: Failure,
  id: "google-drive::permissions::create",
  input: Schema.Struct({
    ...onFile,
    allow_discovery: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "For type domain or anyone, and needed there: true to be found by search, false by its link only.",
      })
    ),
    domain: Schema.optionalKey(
      Schema.String.annotate({
        description: "For type domain: such as example.com.",
      })
    ),
    email: Schema.optionalKey(
      Email.annotate({ description: "For type user or group." })
    ),
    expires_at: Schema.optionalKey(Moment),
    is_drive,
    message: Schema.optionalKey(
      Schema.String.annotate({
        description: "Words for the notification email.",
      })
    ),
    notify: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Email people and groups about it; true unless given.",
      })
    ),
    owner_now,
    role: Role,
    transfer_ownership: Schema.optionalKey(Schema.Boolean),
    type: Schema.Literals(["user", "group", "domain", "anyone"]),
  }).check(
    Schema.makeFilter((input) => {
      const mailed = input.type === "user" || input.type === "group";
      if (mailed !== (input.email !== undefined)) {
        return "email goes with type user or group, and only with them";
      }
      if ((input.type === "domain") !== (input.domain !== undefined)) {
        return "domain goes with type domain, and only with it";
      }
      if (mailed !== (input.allow_discovery === undefined)) {
        return "allow_discovery goes with type domain or anyone, and has to be given with them";
      }
      if (!mailed && input.expires_at !== undefined) {
        return "expires_at goes with type user or group: Drive lets only theirs end";
      }
      if (
        !mailed &&
        (input.notify !== undefined || input.message !== undefined)
      ) {
        return "notify and message go with type user or group: a domain or anyone is not emailed";
      }
      if (input.message !== undefined && input.notify === false) {
        return "message goes in the email that notify false does not send";
      }
      if ((input.role === "owner") !== (input.transfer_ownership === true)) {
        return "role owner needs transfer_ownership true, and only it";
      }
      const why = givesAway(input);
      if (why !== undefined) {
        return why;
      }
      return input.role !== "owner" ||
        (input.type === "user" && input.notify !== false)
        ? true
        : "only a person, type user, can be made owner, and Drive always emails them";
    })
  ),
  tooMuch: IN_DRIVE,
  line: (input) => {
    const whom = WHOM[input.type](input);
    if (input.role === "owner") {
      return approvalLine(
        line`${handedOver(input, whom)}${until(input.expires_at)}. They get an email${input.message === undefined ? nothing : line` saying ${cut(input.message)}`}`,
        { account: input.account }
      );
    }
    const found =
      input.allow_discovery === undefined
        ? nothing
        : line`, ${input.allow_discovery ? line`and find it by search` : line`by its link only`}`;
    const told =
      input.notify === false
        ? line`. They are not emailed`
        : line`. They get an email${input.message === undefined ? nothing : line` saying ${cut(input.message)}`}`;
    return approvalLine(
      line`Let ${whom} ${may(input.role)}${until(input.expires_at)}${found}: ${sharedAs(input)}${input.is_drive === true ? nothing : withAll(input.mime_type)}${input.email === undefined ? nothing : told}`,
      { account: input.account }
    );
  },
  output: Permission,
});

/** The permission a call names, as the person reads it. */
const onPermission = {
  ...onFile,
  id: Id,
  is_drive,
  role_now: Schema.String.annotate({
    description:
      "Its role as google-drive::permissions::list gives it, for the person approving the call. Another one is refused.",
  }),
  whom: Schema.String.annotate({
    description:
      "Whose it is, for the person approving the call: the email, the domain, or anyone, as google-drive::permissions::list gives it. Another one is refused.",
  }),
};
const holder = (whom: string) =>
  whom === "anyone" ? line`anyone who has the link` : address(whom);

/**
 * What a change of a folder or a shared drive leaves as it is, whether somebody may do more or less
 * then: what they were given on a thing in it. The clearest first, the next where names leave no room.
 * https://developers.google.com/workspace/drive/api/guides/manage-sharing
 */
const KEPT = [
  line`. What they were given in it directly stays`,
  line`, direct access stays`,
] as const;

export const {
  contract: updatePermission,
  describe: describeUpdatePermission,
} = asking({
  title: "Change someone's access",
  description:
    "Changes a permission of a file or shared drive: its role or when it ends. Making someone owner needs transfer_ownership true, and only they can give it back.",
  error: Failure,
  id: "google-drive::permissions::update",
  input: Schema.Struct({
    ...onPermission,
    expires_at: Schema.optionalKey(Moment),
    expires_now: Schema.NullOr(Moment).annotate({
      description:
        "When it ends now, as google-drive::permissions::list gives expires_at; null for no end. Another time is refused.",
    }),
    owner_now,
    remove_expiration: Schema.optionalKey(Schema.Literal(true)),
    role: Schema.optionalKey(Role),
    transfer_ownership: Schema.optionalKey(Schema.Boolean),
  }).check(
    Schema.makeFilter((input) => {
      if (
        input.role === undefined &&
        input.expires_at === undefined &&
        input.remove_expiration === undefined
      ) {
        return "give role, expires_at or remove_expiration";
      }
      if (
        input.expires_at !== undefined &&
        input.remove_expiration !== undefined
      ) {
        return "give expires_at or remove_expiration, not both";
      }
      if ((input.role === "owner") !== (input.transfer_ownership === true)) {
        return "role owner needs transfer_ownership true, and only it";
      }
      return givesAway(input) ?? true;
    })
  ),
  tooMuch: IN_DRIVE,
  line: (input) => {
    const now = line`${may(input.role_now)} now${until(input.expires_now ?? undefined)}`;
    const isSet = input.expires_at !== undefined;
    const ends =
      input.remove_expiration === true
        ? line`, with no end`
        : until(input.expires_at);
    if (input.role === "owner") {
      return approvalLine(
        line`${handedOver(input, holder(input.whom), line`, who may ${now}`)}${ends}`,
        { account: input.account }
      );
    }
    const isStill =
      !isSet && input.remove_expiration !== true && input.expires_now !== null;
    const stays = isStill
      ? line`, still until ${moment(input.expires_now)}`
      : ends;
    const all = input.is_drive === true ? nothing : withAll(input.mime_type);
    // Out of a shared drive somebody loses that too, and Google does not say what an end does there.
    const isKept =
      input.is_drive === true ? !isSet && !isStill : isFolder(input.mime_type);
    const kept = isKept ? KEPT : [nothing];
    return clearest(
      kept.map((direct) =>
        approvalLine(
          line`Change what ${holder(input.whom)} may do with ${sharedAs(input)}${all}: ${now}; ${input.role === undefined ? line`the same` : may(input.role)} then${stays}${direct}`,
          { account: input.account }
        )
      )
    );
  },
  output: Permission,
});

/**
 * What goes along when sharing stops. Out of a shared drive somebody loses what they were given in it
 * too, but not out of a folder.
 * https://support.google.com/a/answer/7662202
 * https://developers.google.com/workspace/drive/api/guides/manage-sharing
 */
const leaving = (on: {
  readonly is_drive?: true;
  readonly mime_type: string;
}) => {
  if (on.is_drive === true) {
    return line` and also loses what was shared with them in it`;
  }
  return isFolder(on.mime_type)
    ? line`. What is in it goes too, except what they were given there directly`
    : nothing;
};

export const {
  contract: deletePermission,
  describe: describeDeletePermission,
} = asking({
  title: "Take away someone's access",
  description:
    "Stops sharing a file or shared drive with one person, group, domain or link. Whoever leaves a shared drive also loses what was shared with them in it; whoever a folder is no longer shared with keeps what they were given in it directly.",
  error: Failure,
  id: "google-drive::permissions::delete",
  input: Schema.Struct(onPermission),
  tooMuch: IN_DRIVE,
  line: (input) =>
    approvalLine(
      line`Stop sharing ${sharedAs(input)} with ${holder(input.whom)}, who may ${may(input.role_now)} now${leaving(input)}`,
      { account: input.account }
    ),
  output: Deleted,
});

export const AccessProposal = Schema.Struct({
  created_at: Schema.String,
  file_id: Schema.String,
  id: Schema.String,
  message: Schema.NullOr(Schema.String),
  recipient: Schema.NullOr(Schema.String).annotate({
    description: "Who would get access, by email.",
  }),
  requester: Schema.NullOr(Schema.String).annotate({
    description: "Who asked, by email.",
  }),
  roles: Schema.Array(
    Schema.Struct({ role: Schema.String, view: Schema.NullOr(Schema.String) })
  ),
});

export const listAccessProposals = defineFunction({
  title: "List requests for access",
  ...reads,
  description:
    "Lists the requests for access waiting on a file of a Google Drive account. Only someone who can share the file may list them.",
  error: Failure,
  id: "google-drive::access-proposals::list",
  input: Schema.Struct({
    account,
    file_id: FileId,
    ...PageInput(100, "Drive's"),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    proposals: Schema.Array(AccessProposal),
  }),
});

export const getAccessProposal = defineFunction({
  title: "Show a request for access",
  ...reads,
  description: "Reads one request for access to a file.",
  error: Failure,
  id: "google-drive::access-proposals::get",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: AccessProposal,
});

export const {
  contract: resolveAccessProposal,
  describe: describeResolveAccessProposal,
} = asking({
  title: "Answer a request for access",
  description:
    "Accepts or denies a request for access to a file. Accepting gives the roles named. Say with notify whether Drive emails the requester.",
  error: Failure,
  id: "google-drive::access-proposals::resolve",
  input: Schema.Struct({
    ...onFile,
    action: Schema.Literals(["accept", "deny"]),
    id: Id,
    notify: Schema.Boolean,
    recipient: Who,
    requester: Who,
    roles: Schema.optionalKey(
      Schema.Array(Schema.Literals(["reader", "commenter", "writer"])).annotate(
        { description: "What to give; needed to accept." }
      )
    ),
    view: Schema.optionalKey(
      Schema.Literal("published").annotate({
        description: "Only for a request on a published view.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (input) =>
        (input.action === "accept") === (input.roles ?? []).length > 0 ||
        "roles are what accepting gives: name at least one, and none to deny"
    )
  ),
  line: (input) => {
    const asks =
      input.requester === input.recipient
        ? who(input.recipient)
        : line`${who(input.recipient)}, for whom ${who(input.requester)} asks,`;
    const file = line`${input.view === undefined ? nothing : line`the published view of `}${fileOf(input)}${withAll(input.mime_type)}`;
    const told = input.notify
      ? line`${who(input.requester)} gets an email`
      : line`They are not emailed`;
    return approvalLine(
      input.action === "accept"
        ? line`Let ${asks} ${between((input.roles ?? []).map(may), line` and `)}: ${file}. ${told}`
        : line`Refuse ${asks} access to ${file}. ${told}`,
      { account: input.account }
    );
  },
  output: Schema.Struct({
    action: Schema.Literals(["accept", "deny"]),
    id: Schema.String,
  }),
});
