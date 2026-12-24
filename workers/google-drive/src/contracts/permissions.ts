// Who may do what with a file or shared drive, and the requests for access waiting on it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Deleted,
  Email,
  Failure,
  FileId,
  Id,
  NextPage,
  PageInput,
  RFC3339,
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
  ...reads,
  description:
    "Lists who may see, comment on or change a file or shared drive of a Google Drive account, and how; with published_view also who may answer a Google Form once it is published.",
  error: Failure,
  id: "google-drive::permissions::list",
  input: Schema.Struct({
    account,
    file_id: On,
    ...PageInput(100, "100"),
    published_view: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true also lists the permissions of a published view, such as those who may answer a Google Form; each has view published.",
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
  ...reads,
  description: "Reads one permission of a file or shared drive.",
  error: Failure,
  id: "google-drive::permissions::get",
  input: Schema.Struct({ account, file_id: On, id: Id }),
  output: Permission,
});

export const createPermission = defineFunction({
  ...writes,
  description:
    "Shares a file or shared drive of a Google Drive account: with a person or group by email, with a domain, or with anyone who has the link. Drive emails people and groups unless notify is false. Making someone owner needs transfer_ownership true.",
  error: Failure,
  id: "google-drive::permissions::create",
  input: Schema.Struct({
    account,
    allow_discovery: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "For domain or anyone: can be found by search, not only by link.",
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
    expires_at: Schema.optionalKey(RFC3339),
    file_id: On,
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
    role: Role,
    transfer_ownership: Schema.optionalKey(Schema.Boolean),
    type: Schema.Literals(["user", "group", "domain", "anyone"]),
  }),
  output: Permission,
});

export const updatePermission = defineFunction({
  ...writes,
  description:
    "Changes a permission of a file or shared drive: its role or when it ends. Making someone owner needs transfer_ownership true.",
  error: Failure,
  id: "google-drive::permissions::update",
  input: Schema.Struct({
    account,
    expires_at: Schema.optionalKey(RFC3339),
    file_id: On,
    id: Id,
    remove_expiration: Schema.optionalKey(Schema.Boolean),
    role: Schema.optionalKey(Role),
    transfer_ownership: Schema.optionalKey(Schema.Boolean),
  }),
  output: Permission,
});

export const deletePermission = defineFunction({
  ...writes,
  description:
    "Stops sharing a file or shared drive with one person, group, domain or link.",
  error: Failure,
  id: "google-drive::permissions::delete",
  input: Schema.Struct({ account, file_id: On, id: Id }),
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
  ...reads,
  description: "Reads one request for access to a file.",
  error: Failure,
  id: "google-drive::access-proposals::get",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: AccessProposal,
});

export const resolveAccessProposal = defineFunction({
  ...writes,
  description:
    "Accepts or denies a request for access to a file. Accepting gives the roles named; Drive emails the requester unless notify is false.",
  error: Failure,
  id: "google-drive::access-proposals::resolve",
  input: Schema.Struct({
    account,
    action: Schema.Literals(["accept", "deny"]),
    file_id: FileId,
    id: Id,
    notify: Schema.optionalKey(Schema.Boolean),
    roles: Schema.optionalKey(
      Schema.Array(Schema.Literals(["reader", "commenter", "writer"])).annotate(
        {
          description: "What to give; needed to accept.",
        }
      )
    ),
    view: Schema.optionalKey(
      Schema.Literal("published").annotate({
        description: "Only for a request on a published view.",
      })
    ),
  }),
  output: Schema.Struct({
    action: Schema.Literals(["accept", "deny"]),
    id: Schema.String,
  }),
});
