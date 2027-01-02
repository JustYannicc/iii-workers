import { Id } from "connect/service";
import { blanked } from "connect/service-contract";
// The contracts of what a person does with a Google Doc as a file: copying, renaming, moving,
// starring, trashing, its details and versions, sharing, publishing, approvals and downloading.
// Google's Drive API does these, not the Docs API, so each calls a function of the google-drive
// worker, which must run on the same engine with Drive turned on for the account.
import { Schema } from "effect";
import { ReadFailure, whenKnown } from "google-drive/contracts";
import { reads } from "google-suite";
import { change, IN_TRASH, refused } from "google-suite/asking";
import { withWhom } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";
import {
  addressList,
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import { account, documentId, Failure, NotOffered } from "./fields.ts";

const doc = { account, document_id: documentId };
const email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u));
const Done = Schema.Struct({ done: Schema.Boolean });
const calls = (func: string) =>
  ` It calls google-drive::${func}, so the google-drive worker must run and Drive be turned on for the account.`;

export const copyDocument = change({
  title: "Copy a document",
  description: `Copies a Google Doc, as File > Make a copy does, optionally under a new title or into another folder; copying a template makes a new document from it.${calls("files::copy")}`,
  error: Failure,
  id: "google-docs::documents::copy",
  input: Schema.Struct({
    ...doc,
    folder_id: Schema.optionalKey(
      Id.annotate({
        description:
          "The copy's folder; the original's unless given. A shared folder is refused, since everyone in it would get the copy: name one that is not, or root for My Drive.",
      })
    ),
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  }),
  output: Schema.Struct({
    document_id: Schema.String,
    web_link: Schema.NullOr(Schema.String),
  }),
});

export const renameDocument = change({
  title: "Rename a document",
  description: `Renames a Google Doc, as File > Rename does, and answers the title it had in before.${calls("files::update")}`,
  error: Failure,
  id: "google-docs::documents::rename",
  input: Schema.Struct({
    ...doc,
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    before: Schema.Struct({ title: Schema.String }),
    done: Schema.Boolean,
  }),
});

export const moveDocument = change({
  title: "Move a document to a folder",
  description: `Moves a Google Doc to a folder, as File > Move does, or with shortcut adds a shortcut to it there, as File > Add shortcut to Drive does. It moves the account's own document between folders nobody else has, and answers the folders it was in; the rest is refused, naming the google-drive function that asks the person.${calls("files::update and google-drive::files::create")}`,
  error: Failure,
  id: "google-docs::documents::move",
  input: Schema.Struct({
    ...doc,
    folder_id: Id,
    shortcut: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Add a shortcut there instead of moving it.",
      })
    ),
  }),
  output: Schema.Struct({
    before: Schema.Struct({ folder_ids: Schema.Array(Schema.String) }),
    done: Schema.Boolean,
  }),
});

export const starDocument = change({
  title: "Star or unstar a document",
  description: `Stars a Google Doc, or takes its star away.${calls("files::update")}`,
  error: Failure,
  id: "google-docs::documents::star",
  input: Schema.Struct({ ...doc, starred: Schema.Boolean }),
  output: Done,
});

export const trashDocument = change({
  title: "Move a document to the trash",
  description: `Moves a Google Doc to the trash, as File > Move to trash does, or with restore takes it out again. Drive keeps it there for 30 days; where others have it too, it is published to the web, the account may not take it out again, or Drive does not say, google-drive::files::update-any asks the person.${calls("files::update")}`,
  error: Failure,
  id: "google-docs::documents::trash",
  input: Schema.Struct({
    ...doc,
    restore: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Take it out of the trash instead.",
      })
    ),
  }),
  keeps: IN_TRASH,
  output: Schema.Struct({
    done: Schema.Boolean,
    restorable_until: Schema.NullOr(Schema.String).annotate({
      description: "Until when it can be taken out of the bin again.",
    }),
  }),
});

export const documentDetails = defineFunction({
  title: "Show a document's details",
  ...reads,
  description: `Reads a Google Doc's details as File > Details shows them: title, folders, when it was made and changed, whether it is shared, starred or in the trash.${calls("files::get")}`,
  error: ReadFailure,
  id: "google-docs::documents::details",
  input: Schema.Struct(doc),
  output: Schema.Struct({
    created_at: whenKnown(Schema.String, "When the document was created."),
    folder_ids: Schema.Array(Schema.String),
    modified_at: Schema.String,
    owned_by_me: Schema.Boolean,
    shared: Schema.Boolean,
    starred: Schema.Boolean,
    title: Schema.String,
    trashed: Schema.Boolean,
    web_link: whenKnown(Schema.String, "Where to open it."),
  }),
});

export const listVersions = defineFunction({
  title: "List a document's versions",
  ...reads,
  description: `Lists a Google Doc's versions, oldest first, as File > Version history shows them.${calls("revisions::list")}`,
  error: ReadFailure,
  id: "google-docs::versions::list",
  input: Schema.Struct({
    ...doc,
    page_token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description: "Pass as page_token for more; null on the last page.",
    }),
    versions: Schema.Array(
      Schema.Struct({
        modified_at: Schema.String,
        modified_by: whenKnown(Schema.String, "Who changed this version."),
        published: whenKnown(
          Schema.Boolean,
          "Whether this version was published to the web."
        ),
        revision_id: Schema.String,
      })
    ),
  }),
});

export const { contract: shareDocument, describe: describeShareDocument } =
  refused({
    title: "Share a document (not offered)",
    description:
      "Shares a Google Doc, as Share does: with a person or group by email, a domain, or anyone with the link. Not done here: google-drive::permissions::create does it, so that the person is asked in one place. Fails with NotOffered, naming it.",
    error: Schema.Union([Failure, NotOffered]),
    id: "google-docs::documents::share",
    input: Schema.Struct({
      ...doc,
      domain: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(email),
      message: Schema.optionalKey(Schema.String),
      notify: Schema.optionalKey(Schema.Boolean),
      role: Schema.Literals(["reader", "commenter", "writer", "owner"]),
      transfer_ownership: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Needed, as true, with role owner.",
        })
      ),
      type: Schema.optionalKey(
        Schema.Literals(["user", "group", "domain", "anyone"]).annotate({
          description: "user unless given.",
        })
      ),
    }).check(
      Schema.makeFilter(
        (input: {
          readonly type?: string;
          readonly email?: string;
          readonly domain?: string;
          readonly role: string;
          readonly transfer_ownership?: boolean;
          readonly notify?: boolean;
          readonly message?: string;
        }) => {
          const type = input.type ?? "user";
          if (
            (type === "user" || type === "group") !==
            (input.email !== undefined)
          ) {
            return "email goes with type user or group, and only with them";
          }
          if ((type === "domain") !== (input.domain !== undefined)) {
            return "domain goes with type domain, and only with it";
          }
          if (
            (input.role === "owner") !==
            (input.transfer_ownership === true)
          ) {
            return "role owner needs transfer_ownership true, and only it";
          }
          if (input.role === "owner" && type !== "user") {
            return "only a person, type user, can be made owner";
          }
          if (
            (input.notify !== undefined || input.message !== undefined) &&
            type !== "user" &&
            type !== "group"
          ) {
            return "notify and message go with type user or group: a domain or anyone is not emailed";
          }
          return (
            !(input.transfer_ownership === true && input.notify === false) ||
            "Drive always emails the new owner, so notify false cannot go with transfer_ownership"
          );
        }
      )
    ),
    line: (input) =>
      approvalLine(
        line`Share the Google Doc with the id ${exact(input.document_id)} with ${withWhom(input)} (${own(input.type ?? "user")}) as ${own(input.role)}${input.transfer_ownership === true ? line`, giving it away` : nothing}${input.notify === false ? line`, without an email` : nothing}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    output: Schema.Struct({ permission_id: Schema.String }),
    refuses: "google-drive::permissions::create does it and asks the person.",
  });

export const { contract: publishDocument, describe: describePublishDocument } =
  refused({
    title: "Publish a document (not offered)",
    description:
      "Publishes a Google Doc to the web, as File > Share > Publish to web does, or stops publishing it. Not done here: google-drive::revisions::update-any does it, so that the person is asked in one place. Fails with NotOffered, naming it.",
    error: Schema.Union([Failure, NotOffered]),
    id: "google-docs::documents::publish",
    input: Schema.Struct({ ...doc, published: Schema.Boolean }),
    line: (input) =>
      approvalLine(
        line`${input.published ? line`Publish` : line`Stop publishing`} the Google Doc with the id ${exact(input.document_id)}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    output: Schema.Struct({
      published: Schema.Boolean,
      web_link: Schema.NullOr(Schema.String).annotate({
        description: "The published page, while it is published.",
      }),
    }),
    refuses: "google-drive::revisions::update-any does it and asks the person.",
  });

export const { contract: requestApproval, describe: describeRequestApproval } =
  refused({
    title: "Ask for an approval (not offered)",
    description:
      "Asks people to approve a Google Doc, as File > Approvals does; Drive emails them. Not done here: google-drive::approvals::start does it, so that the person is asked in one place. Fails with NotOffered, naming it.",
    error: Schema.Union([Failure, NotOffered]),
    id: "google-docs::approvals::request",
    input: Schema.Struct({
      ...doc,
      due_at: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      reviewers: Schema.Array(email).check(Schema.isMinLength(1)),
    }),
    line: (input) =>
      approvalLine(
        line`Ask ${addressList(input.reviewers)} to approve the Google Doc with the id ${exact(input.document_id)}${input.due_at === undefined ? nothing : line` by ${exact(input.due_at)}`}${input.message === undefined ? nothing : line`, saying ${cut(input.message)}`}`,
        { account: input.account }
      ),
    onBehalf: "sends",
    output: Schema.Struct({ approval_id: Schema.String }),
    refuses: "google-drive::approvals::start does it and asks the person.",
  });

export const ExportFormat = Schema.Literals([
  "md",
  "pdf",
  "docx",
  "txt",
  "html",
  "odt",
  "rtf",
  "epub",
]);

export const exportDocument = defineFunction({
  title: "Download a document",
  ...reads,
  description: `Downloads a Google Doc, as File > Download does: md as Markdown (plain text through Google's tools, see left_out), a long one in parts (pass next_char back as from_char), pdf and docx as the file's bytes in base64. txt, html, odt, rtf and epub fail with NotOffered until the Drive worker exports them.${calls("files::read and google-drive::files::download")}`,
  error: Schema.Union([ReadFailure, NotOffered]),
  id: "google-docs::documents::export",
  input: Schema.Struct({
    ...doc,
    format: ExportFormat,
    from_char: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "For md: where to start, a next_char from the part before; the beginning unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    base64: Schema.NullOr(Schema.String).annotate({
      description: "The file, for pdf and docx.",
    }),
    blanked,
    left_out: Schema.optionalKey(
      Schema.String.annotate({
        description: "What Google may have left out of the document.",
      })
    ),
    content_type: Schema.String,
    next_char: Schema.NullOr(Schema.Int).annotate({
      description:
        "For md: where the rest starts, to pass back as from_char; null when this part ends the document.",
    }),
    text: Schema.NullOr(Schema.String).annotate({
      description: "The file, or a part of it, for md.",
    }),
    truncated: Schema.Boolean.annotate({
      description:
        "The text goes on past this part: read the rest from next_char.",
    }),
  }),
});
