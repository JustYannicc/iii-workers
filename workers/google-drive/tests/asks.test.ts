// Every function that reaches others, takes something from them or deletes for good: the table that
// `google-suite/testing` holds for each.
import assert from "node:assert/strict";

import { given } from "connect/service";
import {
  casesOf,
  KNOWN_BY_ITS_NAME,
  thatAsk,
  untyped,
} from "google-suite/testing";
import type { Case } from "google-suite/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { DETAIL_FIELDS } from "../src/drive.ts";
import { handlers } from "../src/functions.ts";
import {
  asked,
  FINGERPRINT,
  asking,
  DOC,
  FOLDER,
  linesOf,
  PDF,
  THERE,
} from "./approvals.ts";
import type { Said, There } from "./approvals.ts";

const LONG = "Road trip ".repeat(20);
const AT = "2026-12-24T17:00:00Z";
const MADE_AT = "2026-12-08T10:00:00.000Z";
const NAME = /"report\.pdf"/u;
const ADA = "ada@example.com";
const BO = "bo@example.com";

const one = casesOf(asking);

const account = [{ account: "work" }];
/** The file most of them are about, and how a call that has it otherwise ends. */
const onFile = { file_id: "file1", file_name: "report.pdf", mime_type: PDF };
const file = {
  account,
  file_id: KNOWN_BY_ITS_NAME,
  file_name: [{ file_name: "other.pdf" }],
  mime_type: [{ mime_type: DOC }, { mime_type: FOLDER }],
};
const otherFile = [{ file_name: "report" }, { mime_type: DOC }];

const version = { ...onFile, id: "v1", modified_at: MADE_AT };
const aVersion = {
  ...file,
  id: KNOWN_BY_ITS_NAME,
  modified_at: [{ modified_at: AT }],
};
const otherVersion = [...otherFile, { modified_at: AT }];

const permission = { ...onFile, id: "p1", role_now: "reader", whom: BO };
const aPermission = {
  ...file,
  id: KNOWN_BY_ITS_NAME,
  is_drive: [{ is_drive: true as const }],
  role_now: [{ role_now: "commenter" }],
  whom: [{ whom: ADA }, { whom: "anyone" }],
};
const otherPermission = [
  ...otherFile,
  { is_drive: true as const },
  { role_now: "writer" },
  { whom: ADA },
  { whom: "" },
];

const ENDS = "2026-12-31T17:00:00.000Z";
const giving = {
  owner_now: ADA,
  role: "owner",
  transfer_ownership: true,
} as const;

const approval = { ...onFile, id: "a1", message: "Fine", started_by: ADA };
const anApproval = {
  ...file,
  id: KNOWN_BY_ITS_NAME,
  started_by: [{ started_by: BO }, { started_by: null }],
};
const otherApproval = [...otherFile, { started_by: BO }, { started_by: null }];

const answers: readonly Case[] = (
  [
    [
      "approve",
      contracts.approveApproval,
      contracts.describeApproveApproval,
      "Approve what was asked by",
      "The last yes may lock the file. ",
    ],
    [
      "decline",
      contracts.declineApproval,
      contracts.describeDeclineApproval,
      "Decline what was asked by",
      "That ends it. ",
    ],
    [
      "cancel",
      contracts.cancelApproval,
      contracts.describeCancelApproval,
      "Cancel the approval asked by",
      "",
    ],
  ] as const
).map(([verb, contract, describe, says, then]) =>
  one(contract, describe, {
    body: { message: "Fine" },
    crowd: { message: LONG },
    elsewhere: otherApproval,
    input: approval,
    keeps: NAME,
    line: `${says} "${ADA}" for the Drive file "report.pdf", saying "Fine". ${then}Who asked and every reviewer who can open it get an email. As default account`,
    samples: {
      ...anApproval,
      message: [{ message: "No" }, { message: undefined }],
    },
    went: `POST /drive/v3/files/file1/approvals/a1:${verb}?fields=approvalId%2CtargetFileId%2CcreateTime%2CmodifyTime%2CcompleteTime%2CdueTime%2Cstatus%2Cinitiator%2CreviewerResponses%2CapprovedRevisionId`,
  })
);

const sharing: readonly Case[] = [
  one(contracts.createPermission, contracts.describeCreatePermission, {
    body: {
      emailAddress: BO,
      expirationTime: AT,
      role: "writer",
      type: "user",
    },
    crowd: { message: LONG },
    elsewhere: [...otherFile, { is_drive: true }],
    input: {
      ...onFile,
      email: BO,
      expires_at: AT,
      message: "Have a look",
      role: "writer",
      type: "user",
    },
    keeps: NAME,
    line: `Let "${BO}" edit (and share unless forbidden), until ${AT}: the Drive file "report.pdf". They get an email saying "Have a look". As default account`,
    samples: {
      ...file,
      allow_discovery: [true, false].map((allow_discovery) => ({
        allow_discovery,
        email: undefined,
        expires_at: undefined,
        message: undefined,
        type: "anyone" as const,
      })),
      domain: [
        {
          allow_discovery: false,
          domain: "example.com",
          email: undefined,
          expires_at: undefined,
          message: undefined,
          type: "domain",
        },
      ],
      email: [{ email: ADA }],
      expires_at: [{ expires_at: undefined }, { expires_at: MADE_AT }],
      is_drive: [{ is_drive: true }],
      message: [{ message: "Look" }, { message: undefined }],
      notify: [{ message: undefined, notify: false }],
      role: [
        { role: "reader" },
        { role: "commenter" },
        { role: "fileOrganizer" },
        { role: "organizer" },
      ],
      owner_now: [
        { ...giving, expires_at: undefined },
        { ...giving, expires_at: undefined, owner_now: "cy@example.com" },
      ],
      transfer_ownership: [{ ...giving, message: undefined }],
      type: [{ type: "group" }],
    },
    went: "POST /drive/v3/files/file1/permissions?emailMessage=Have+a+look&fields=id%2Ctype%2Crole%2CemailAddress%2Cdomain%2CdisplayName%2CallowFileDiscovery%2CexpirationTime%2CpendingOwner&supportsAllDrives=true",
  }),
  one(contracts.updatePermission, contracts.describeUpdatePermission, {
    body: { expirationTime: AT, role: "writer" },
    elsewhere: [...otherPermission, { expires_now: null }, { expires_now: AT }],
    input: { ...permission, expires_at: AT, expires_now: ENDS, role: "writer" },
    keeps: NAME,
    line: `Change what "${BO}" may do with the Drive file "report.pdf": read now, until ${ENDS}; edit (and share unless forbidden) then, until ${AT}. As default account`,
    samples: {
      ...aPermission,
      expires_at: [{ expires_at: undefined }, { expires_at: MADE_AT }],
      remove_expiration: [{ expires_at: undefined, remove_expiration: true }],
      role: [{ role: undefined }, { role: "commenter" }],
      expires_now: [{ expires_now: null }, { expires_now: MADE_AT }],
      owner_now: [{ ...giving, owner_now: "cy@example.com" }],
      transfer_ownership: [giving],
    },
  }),
  one(contracts.deletePermission, contracts.describeDeletePermission, {
    elsewhere: otherPermission,
    input: permission,
    keeps: NAME,
    line: `Stop sharing the Drive file "report.pdf" with "${BO}", who may read now. As default account`,
    samples: aPermission,
    went: "DELETE /drive/v3/files/file1/permissions/p1?supportsAllDrives=true",
  }),
  one(
    contracts.resolveAccessProposal,
    contracts.describeResolveAccessProposal,
    {
      body: { action: "ACCEPT", role: ["reader"], sendNotification: true },
      elsewhere: [
        ...otherFile,
        { requester: ADA },
        { recipient: null },
        { recipient: BO },
      ],
      input: {
        ...onFile,
        action: "accept",
        id: "q1",
        notify: true,
        recipient: "cy@example.com",
        requester: BO,
        roles: ["reader"],
      },
      keeps: NAME,
      line: `Let "cy@example.com", for whom "${BO}" asks, read: the Drive file "report.pdf". "${BO}" gets an email. As default account`,
      samples: {
        ...file,
        action: [{ action: "deny", roles: undefined }],
        id: KNOWN_BY_ITS_NAME,
        notify: [{ notify: false }],
        recipient: [{ recipient: BO }, { recipient: null }],
        requester: [{ requester: ADA }, { requester: null }],
        roles: [{ roles: ["writer"] }, { roles: ["reader", "commenter"] }],
        view: [{ view: "published" }],
      },
    }
  ),
];

const approvals: readonly Case[] = [
  one(contracts.startApproval, contracts.describeStartApproval, {
    body: {
      dueTime: AT,
      fileContentChangeBehavior: "RESET_APPROVAL",
      lockFile: true,
      message: "By Friday",
      reviewerEmails: [BO],
    },
    crowd: { message: LONG },
    elsewhere: otherFile,
    input: {
      ...onFile,
      due_at: AT,
      lock_file: true,
      message: "By Friday",
      on_change: "reset",
      reviewers: [BO],
    },
    keeps: NAME,
    line: `Ask "${BO}" to approve the Drive file "report.pdf" by ${AT}, locked (editors can unlock), edits undo approvals, the last yes locks it, saying "By Friday". They get an email if they can open it. As default account`,
    samples: {
      ...file,
      due_at: [{ due_at: MADE_AT }, { due_at: undefined }],
      lock_file: [{ lock_file: false }],
      message: [{ message: "Soon" }, { message: undefined }],
      on_change: [{ on_change: "keep" }],
      reviewers: [{ reviewers: [ADA] }, { reviewers: [ADA, BO] }],
    },
  }),
  ...answers,
  one(contracts.commentApproval, contracts.describeCommentApproval, {
    body: { message: "Fine" },
    crowd: { message: LONG },
    elsewhere: otherApproval,
    input: approval,
    keeps: NAME,
    line: `Comment "Fine" on the approval asked by "${ADA}" for the Drive file "report.pdf". Who asked and every reviewer who can open it get an email. As default account`,
    samples: { ...anApproval, message: [{ message: "No" }] },
  }),
  one(contracts.reassignApproval, contracts.describeReassignApproval, {
    body: {
      addReviewers: [{ addedReviewerEmail: ADA }],
      message: "Fine",
      replaceReviewers: [
        { addedReviewerEmail: "di@example.com", removedReviewerEmail: BO },
      ],
    },
    crowd: { message: LONG },
    elsewhere: otherApproval,
    input: {
      ...approval,
      add: [ADA],
      replace: [{ from: BO, to: "di@example.com" }],
    },
    keeps: NAME,
    line: `In the approval asked by "${ADA}" for the Drive file "report.pdf": ask "${ADA}" too, ask "di@example.com" instead of "${BO}", saying "Fine". Who asked and every reviewer who can open it get an email. As default account`,
    nested: {
      from: [{ replace: [{ from: ADA, to: "di@example.com" }] }],
      to: [{ replace: [{ from: BO, to: "ed@example.com" }] }],
    },
    samples: {
      ...anApproval,
      add: [{ add: [BO] }, { add: undefined }],
      message: [{ message: "No" }, { message: undefined }],
      replace: [{ replace: undefined }],
    },
  }),
];

const comments: readonly Case[] = [
  one(contracts.createComment, contracts.describeCreateComment, {
    body: {
      content: "Check this",
      quotedFileContent: { mimeType: "text/plain", value: "Total" },
    },
    crowd: { content: LONG, quoted: LONG },
    elsewhere: otherFile,
    input: { ...onFile, content: "Check this", quoted: "Total" },
    keeps: NAME,
    line: 'Comment "Check this" on "Total" in the Drive file "report.pdf". People in the file may get an email. As default account',
    samples: {
      ...file,
      content: [{ content: "Look" }, { content: `${LONG} +${BO}` }],
      quoted: [{ quoted: "Sum" }, { quoted: undefined }],
    },
  }),
  one(contracts.updateComment, contracts.describeUpdateComment, {
    body: { content: "Is it?" },
    crowd: { content: LONG, content_now: LONG },
    elsewhere: [...otherFile, { content_now: "Is this" }],
    input: {
      ...onFile,
      content: "Is it?",
      content_now: "Is this right?",
      id: "c1",
    },
    keeps: NAME,
    line: 'Change the account\'s own comment "Is this right?" on the Drive file "report.pdf" to say "Is it?". People in the file may get an email. As default account',
    samples: {
      ...file,
      content: [{ content: "Look" }],
      content_now: [{ content_now: "No" }],
      id: KNOWN_BY_ITS_NAME,
    },
  }),
  one(contracts.deleteComment, contracts.describeDeleteComment, {
    crowd: { content_now: LONG },
    elsewhere: [
      ...otherFile,
      { content_now: "Is this" },
      { replies_now: 1 },
      { replies_now: 3 },
    ],
    input: {
      ...onFile,
      content_now: "Is this right?",
      id: "c1",
      replies_now: 2,
    },
    keeps: NAME,
    line: 'Delete for good, for everyone, the account\'s own comment "Is this right?" and the 2 replies to it, other people\'s too, on the Drive file "report.pdf". As default account',
    samples: {
      ...file,
      content_now: [{ content_now: "No" }],
      id: KNOWN_BY_ITS_NAME,
      replies_now: [{ replies_now: 0 }, { replies_now: 1 }],
    },
    went: "DELETE /drive/v3/files/file1/comments/c1",
  }),
  one(contracts.createReply, contracts.describeCreateReply, {
    body: { action: "resolve", content: "Done" },
    crowd: { comment_text: LONG, content: LONG },
    elsewhere: [
      ...otherFile,
      { comment_by: BO },
      { comment_by: null },
      { comment_text: "Is this" },
    ],
    input: {
      ...onFile,
      action: "resolve",
      comment_by: ADA,
      comment_id: "c1",
      comment_text: "Is this right?",
      content: "Done",
    },
    keeps: NAME,
    line: `Reply "Done" to and resolve the comment by "${ADA}", "Is this right?", on the Drive file "report.pdf". People in the file may get an email. As default account`,
    samples: {
      ...file,
      action: [{ action: "reopen" }, { action: undefined }],
      comment_by: [{ comment_by: BO }, { comment_by: null }],
      comment_id: KNOWN_BY_ITS_NAME,
      comment_text: [{ comment_text: "Right?" }],
      content: [
        { content: "Yes" },
        { content: undefined },
        { action: "reopen", content: undefined },
      ],
    },
  }),
  one(contracts.updateReply, contracts.describeUpdateReply, {
    body: { content: "No" },
    crowd: { content: LONG, content_now: LONG },
    elsewhere: [...otherFile, { content_now: "Ye" }],
    input: {
      ...onFile,
      comment_id: "c1",
      content: "No",
      content_now: "Yes",
      id: "r1",
    },
    keeps: NAME,
    line: 'Change the account\'s own reply "Yes" on the Drive file "report.pdf" to say "No". People in the file may get an email. As default account',
    samples: {
      ...file,
      comment_id: KNOWN_BY_ITS_NAME,
      content: [{ content: "Look" }],
      content_now: [{ content_now: "Sure" }],
      id: KNOWN_BY_ITS_NAME,
    },
  }),
  one(contracts.deleteReply, contracts.describeDeleteReply, {
    crowd: { content_now: LONG },
    elsewhere: [...otherFile, { content_now: "Ye" }],
    input: { ...onFile, comment_id: "c1", content_now: "Yes", id: "r1" },
    keeps: NAME,
    line: 'Delete for good, for everyone, the account\'s own reply "Yes" on the Drive file "report.pdf". As default account',
    samples: {
      ...file,
      comment_id: KNOWN_BY_ITS_NAME,
      content_now: [{ content_now: "Sure" }],
      id: KNOWN_BY_ITS_NAME,
    },
    went: "DELETE /drive/v3/files/file1/comments/c1/replies/r1",
  }),
];

const versions: readonly Case[] = [
  one(contracts.updateAnyRevision, contracts.describeUpdateAnyRevision, {
    body: { publishAuto: false, published: true },
    elsewhere: otherVersion,
    input: { ...version, publish_auto: false, published: true },
    keeps: NAME,
    line: `PUBLISH the version of ${MADE_AT} of the Drive file "report.pdf", but no later edit: ANYONE on the internet who has its address can read it. As default account`,
    samples: {
      ...aVersion,
      keep_forever: [
        { keep_forever: false, publish_auto: undefined, published: undefined },
      ],
      publish_auto: [{ publish_auto: true }],
      published: [{ publish_auto: undefined, published: false }],
      // Said or not, everyone can read it: only `false` keeps anybody out.
      published_outside_domain: [{ published_outside_domain: false }],
    },
  }),
  one(contracts.restoreRevision, contracts.describeRestoreRevision, {
    elsewhere: otherVersion,
    input: version,
    keeps: NAME,
    line: `Put the version of ${MADE_AT} back as the newest of the Drive file "report.pdf", for everyone who can open it. Drive keeps the one before for up to 30 days. As default account`,
    samples: aVersion,
  }),
  one(contracts.deleteRevision, contracts.describeDeleteRevision, {
    elsewhere: otherVersion,
    input: version,
    keeps: NAME,
    line: `DELETE FOR GOOD the version of ${MADE_AT} of the Drive file "report.pdf", for everyone who can open it. As default account`,
    samples: aVersion,
    went: "DELETE /drive/v3/files/file1/revisions/v1",
  }),
];

const TEAM = { id: "team", name: "Team" };
const EVERYONE = { id: "team", name: "Everyone" };
const NO_FOLDER = { id: "doc1", name: "Garden plans" };
const stays = {
  from_folder: undefined,
  to_folder: undefined,
};
const DETAILS = new URLSearchParams({
  fields: DETAIL_FIELDS.replace(
    "(readOnly)",
    "(ownerRestricted,readOnly,reason)"
  ),
}).toString();
const NAMED = {
  id: "file1",
  mime_type: PDF,
  name: "report.pdf",
  size: "2400000",
};
const FROM = { id: "from", mime_type: PDF, name: "report-new.pdf", size: "3" };

const files: readonly Case[] = [
  one(contracts.createAnyFile, contracts.describeCreateAnyFile, {
    body: {
      description: "For all",
      mimeType: "application/vnd.google-apps.shortcut",
      name: "Budget",
      parents: ["team"],
      shortcutDetails: { targetId: "doc1" },
    },
    crowd: { description: LONG },
    elsewhere: [
      { folder: EVERYONE },
      { folder: NO_FOLDER },
      { target_name: "Garden" },
    ],
    input: {
      description: "For all",
      folder: TEAM,
      name: "Budget",
      target_id: "doc1",
      target_name: "Garden plans",
      type: "shortcut",
    },
    keeps: /"Budget", to "Garden plans", .*into the Drive folder "Team"/u,
    line: 'Put a shortcut called "Budget", to "Garden plans", described as "For all", into the Drive folder "Team", for everyone there; in a shared drive, that owns it. As default account',
    nested: { id: KNOWN_BY_ITS_NAME },
    samples: {
      account,
      description: [{ description: "Mine" }, { description: undefined }],
      folder: [{ folder: EVERYONE }],
      name: [{ name: "Costs" }],
      target_id: KNOWN_BY_ITS_NAME,
      target_name: [{ target_name: "Garden" }],
      type: (
        [
          "document",
          "drawing",
          "folder",
          "presentation",
          "spreadsheet",
        ] as const
      ).map((type) => ({ target_id: undefined, target_name: undefined, type })),
    },
  }),
  one(contracts.updateAnyFile, contracts.describeUpdateAnyFile, {
    body: {},
    crowd: { lock_reason: LONG, locked: true, ...stays },
    elsewhere: [
      ...otherFile,
      { from_folder: "Plan" },
      { from_folder: null },
      { to_folder: EVERYONE },
      { to_folder: NO_FOLDER },
      { to_drive: "Team" },
      { from_drive: "Team" },
      { to_folder: { id: "org", name: "Company" } },
      { ...stays, restorable: false, trashed: true },
    ],
    input: {
      ...onFile,
      from_folder: "Plans",
      to_folder: TEAM,
    },
    keeps: NAME,
    line: 'Move the Drive file "report.pdf" from "Plans" to "Team". People with the new folder get it, with the old one may lose it. As default account',
    nested: { id: KNOWN_BY_ITS_NAME, name: KNOWN_BY_ITS_NAME },
    samples: {
      ...file,
      editors_can_share: [
        { ...stays, editors_can_share: true },
        { ...stays, editors_can_share: false },
      ],
      from_folder: [{ from_folder: "Old" }, { from_folder: null }],
      lock_reason: [{ ...stays, lock_reason: "Final", locked: true }],
      locked: [
        { ...stays, locked: true },
        { ...stays, locked: false },
      ],
      to_folder: [
        { to_folder: EVERYONE },
        { ...stays, locked: true, viewers_can_copy: true },
      ],
      from_drive: [
        { from_drive: "Family" },
        { from_drive: "Family", to_drive: "Team" },
      ],
      owner_now: [{ owner_now: BO, to_drive: "Team" }],
      to_drive: [
        { to_drive: "Team" },
        { to_drive: "Family" },
        { to_drive: null },
      ],
      restorable: [
        { ...stays, restorable: true, trashed: true },
        { ...stays, restorable: false, trashed: true },
      ],
      trashed: [
        { ...stays, restorable: true, trashed: true, viewers_can_copy: true },
      ],
      viewers_can_copy: [
        { ...stays, viewers_can_copy: true },
        { ...stays, viewers_can_copy: false },
      ],
    },
    went: `PATCH /drive/v3/files/file1?addParents=team&${DETAILS}&removeParents=mine&supportsAllDrives=true`,
  }),
  one(contracts.deleteFile, contracts.describeDeleteFile, {
    elsewhere: [
      { name: "report" },
      { mime_type: DOC },
      { others_have_it: false },
    ],
    input: {
      id: "file1",
      mime_type: PDF,
      name: "report.pdf",
      others_have_it: true,
    },
    keeps: NAME,
    line: 'DELETE FOR GOOD, not to the bin, the Drive file "report.pdf", for the others who have it too. As default account',
    samples: {
      account,
      id: KNOWN_BY_ITS_NAME,
      mime_type: [{ mime_type: DOC }, { mime_type: FOLDER }],
      name: [{ name: "other.pdf" }],
      others_have_it: [{ others_have_it: false }],
    },
    went: "DELETE /drive/v3/files/file1?supportsAllDrives=true",
  }),
  one(contracts.emptyTrash, contracts.describeEmptyTrash, {
    crowd: { latest: [LONG, LONG, LONG] },
    elsewhere: [
      { files: 3 },
      { fingerprint: "0".repeat(64) },
      { latest: ["Old plan"] },
      { latest: ["Draft", "Old plan", "Notes"] },
      { drive_id: "sd1", drive_name: "Everyone" },
    ],
    input: {
      files: 4,
      fingerprint: FINGERPRINT,
      latest: ["Old plan", "Draft", "Notes"],
    },
    keeps: /\d more/u,
    line: 'DELETE FOR GOOD all 4 files in the bin of My Drive: "Old plan", "Draft", "Notes", 1 more. Whoever can still open one loses it. As default account',
    samples: {
      account,
      drive_id: KNOWN_BY_ITS_NAME,
      drive_name: [{ drive_id: "sd1", drive_name: "Team" }],
      files: [{ files: 5 }],
      fingerprint: KNOWN_BY_ITS_NAME,
      latest: [{ latest: ["Old plan", "Draft", "List"] }],
    },
    went: "DELETE /drive/v3/files/trash",
  }),
  one(contracts.replaceFile, contracts.describeReplace, {
    elsewhere: [],
    input: { file: NAMED, from: FROM },
    keeps: NAME,
    line: 'Replace the content of the Drive file "report.pdf" ("application/pdf", 2.4 MB) with that of "report-new.pdf" ("application/pdf", 3 bytes), for everyone who can open it. As default account',
    nested: {
      id: KNOWN_BY_ITS_NAME,
      mime_type: [
        { file: { ...NAMED, mime_type: "text/csv" } },
        { from: { ...FROM, mime_type: "text/csv" } },
      ],
      name: [
        { file: { ...NAMED, name: "x" } },
        { from: { ...FROM, name: "x" } },
      ],
      size: [
        { file: { ...NAMED, size: "1" } },
        { file: { ...NAMED, size: null } },
        { from: { ...FROM, size: "1" } },
      ],
    },
    samples: { account, file: [{ file: FROM }], from: [{ from: NAMED }] },
  }),
  one(contracts.copyAnyFile, contracts.describeCopyAny, {
    body: {
      mimeType: "application/vnd.google-apps.spreadsheet",
      name: "Prices",
      parents: ["team"],
    },
    elsewhere: [{ folder: EVERYONE }, { folder: NO_FOLDER }],
    input: {
      convert_to: "spreadsheet",
      file: NAMED,
      folder: TEAM,
      new_name: "Prices",
    },
    keeps: NAME,
    line: 'Copy the Drive file "report.pdf" ("application/pdf", 2.4 MB), made a Google Sheet whose formulas may fetch addresses, as "Prices" into the folder "Team", for everyone there; in a shared drive, that owns it. As default account',
    nested: {
      id: KNOWN_BY_ITS_NAME,
      mime_type: ["form", "spreadsheet"].map((kind) => ({
        file: {
          ...NAMED,
          mime_type: `application/vnd.google-apps.${kind}`,
          size: null,
        },
      })),
      name: [{ file: { ...NAMED, name: "x" } }, { folder: EVERYONE }],
      size: [{ file: { ...NAMED, size: "1" } }],
    },
    samples: {
      account,
      convert_to: [
        { convert_to: "document" },
        { convert_to: "presentation" },
        { convert_to: undefined },
      ],
      file: [{ file: FROM }],
      folder: [{ folder: NO_FOLDER }],
      new_name: [{ new_name: "Costs" }, { new_name: undefined }],
    },
  }),
];

type LabelChange =
  (typeof contracts.modifyLabels.input.Type)["changes"][number];
type LabelField = NonNullable<LabelChange["fields"]>[number];
const label = (change: Partial<LabelChange>) => ({
  label_id: "l1",
  ...change,
});
const field = (change: Partial<LabelField>) => ({
  changes: [label({ fields: [{ field_id: "f1", goes: [], ...change }] })],
});
/** Two labels changed, and what goes with that. */
const relabelling = ({
  first = ["Q0"],
  removed = ["Late", BO],
  second = [],
}: {
  readonly first?: readonly string[];
  readonly removed?: readonly string[];
  readonly second?: readonly string[];
}) => ({
  changes: [
    label({
      fields: [
        { field_id: "f1", goes: first, texts: ["Q1"] },
        { field_id: "f2", goes: second, unset: true },
      ],
    }),
    { goes: removed, label_id: "l2", remove: true },
  ],
});
const DRIVE = { id: "sd1", name_now: "Team" };
const aDrive = {
  account,
  as_admin: [{ as_admin: true }],
  id: KNOWN_BY_ITS_NAME,
  name_now: [{ name_now: "Everyone" }],
};
type Restrictions =
  (typeof contracts.updateAnyDrive.input.Type)["restrictions"];
const rule = (restrictions: Restrictions) => [{ restrictions }];

const rest: readonly Case[] = [
  one(contracts.modifyLabels, contracts.describeModifyLabels, {
    body: {
      labelModifications: [
        {
          fieldModifications: [
            { fieldId: "f1", setTextValues: ["Q1"] },
            { fieldId: "f2", unsetValues: true },
          ],
          labelId: "l1",
        },
        { labelId: "l2", removeLabel: true },
      ],
    },
    elsewhere: [
      ...otherFile,
      relabelling({ first: [] }),
      relabelling({ first: ["Q0", "Q1"] }),
      relabelling({ second: ["Due"] }),
      relabelling({ removed: [BO] }),
      relabelling({ removed: [] }),
    ],
    input: { ...onFile, ...relabelling({}) },
    keeps: NAME,
    line: `On the Drive file "report.pdf": label "l1", field "f1" becomes the text "Q1", NO LONGER "Q0", field "f2" emptied; take off label "l2", and with it "Late", "${BO}". Rules for labels may act on it. As default account`,
    nested: {
      dates: [field({ dates: ["2026-12-24"] })],
      field_id: [field({ field_id: "f9" })],
      fields: [{ changes: [label({ fields: [] })] }],
      integers: [field({ integers: ["7"] })],
      label_id: [{ changes: [label({ label_id: "l9" })] }],
      goes: [
        field({ goes: ["7"], unset: true }),
        { changes: [label({ goes: ["8"], remove: true })] },
      ],
      remove: [{ changes: [label({ goes: [], remove: true })] }],
      selections: [field({ selections: ["7"] })],
      texts: [field({ texts: ["7"] })],
      unset: [field({ unset: true })],
      users: [field({ users: [BO] })],
    },
    samples: { ...file, changes: [{ changes: [label({})] }] },
    there: {
      "files/file1/listLabels": {
        labels: [
          {
            fields: {
              f1: { text: ["Q1", "Q0"], valueType: "text" },
              f3: { text: ["Kept"], valueType: "text" },
            },
            id: "l1",
          },
          {
            fields: {
              f7: { user: [{ emailAddress: BO }], valueType: "user" },
              f8: { text: ["Late"], valueType: "text" },
            },
            id: "l2",
          },
        ],
      },
    },
  }),
  one(contracts.updateAnyDrive, contracts.describeUpdateAnyDrive, {
    body: {
      name: "Family",
      restrictions: { driveMembersOnly: true },
      themeId: "sun",
    },
    elsewhere: [{ name_now: "Everyone" }],
    input: {
      ...DRIVE,
      name: "Family",
      restrictions: { members_only: true },
      theme_id: "sun",
    },
    keeps: /"Team"/u,
    line: 'Shared drive "Team": call it "Family"; give it the theme "sun"; its old look is lost; only its members may open its files, others lose them. As default account',
    nested: {
      admin_managed: [
        ...rule({ admin_managed: true }),
        ...rule({ admin_managed: false }),
      ],
      copy_requires_writer: [
        ...rule({ copy_requires_writer: true }),
        ...rule({ copy_requires_writer: false }),
      ],
      domain_users_only: [
        ...rule({ domain_users_only: true }),
        ...rule({ domain_users_only: false }),
      ],
      members_only: rule({ members_only: false }),
      sharing_folders_requires_organizer: [
        ...rule({ sharing_folders_requires_organizer: true }),
        ...rule({ sharing_folders_requires_organizer: false }),
      ],
    },
    samples: {
      ...aDrive,
      color: [{ color: "#000000", theme_id: undefined }],
      name: [{ name: "Home" }, { name: undefined }],
      restrictions: [{ restrictions: undefined }],
      theme_id: [{ theme_id: "moon" }, { theme_id: undefined }],
    },
  }),
  one(contracts.deleteDrive, contracts.describeDeleteDrive, {
    elsewhere: [
      { name_now: "Everyone" },
      { files_in_bin: 0 },
      { files_in_bin: 5 },
      { bin_fingerprint: "0".repeat(64) },
    ],
    input: { ...DRIVE, bin_fingerprint: FINGERPRINT, files_in_bin: 4 },
    keeps: /"Team"/u,
    line: 'DELETE FOR GOOD the shared drive "Team" and the 4 files in its bin, for everyone in it. As default account',
    samples: {
      ...aDrive,
      as_admin: [
        { as_admin: true, bin_fingerprint: undefined, files_in_bin: undefined },
      ],
      bin_fingerprint: KNOWN_BY_ITS_NAME,
      files_in_bin: [{ files_in_bin: 0 }, { files_in_bin: 1 }],
      with_items: [
        {
          as_admin: true,
          bin_fingerprint: undefined,
          files_in_bin: undefined,
          with_items: true,
        },
      ],
    },
    went: "DELETE /drive/v3/drives/sd1",
  }),
];

const cases = [
  ...sharing,
  ...approvals,
  ...comments,
  ...versions,
  ...files,
  ...rest,
];

for (const { holds } of cases) {
  for (const [name, hold] of holds) {
    test(name, hold);
  }
}

test("every function that asks is in the table", () => {
  assert.deepEqual(thatAsk(handlers), cases.map(({ id }) => id).toSorted());
});

test("names are never cut: a call whose line cannot hold them is refused, and says so", async () => {
  const name = `${"a".repeat(250)}.pdf`;
  const input = { id: "file1", mime_type: PDF, name, others_have_it: true };
  const { failure, sent } = await asked(untyped(contracts.deleteFile), input);
  assert.match(String(failure), /could not read all of what and whom/u);
  assert.equal(sent.length, 0);
  const lines = await linesOf(contracts.describeDeleteFile, [
    input,
    { ...input, name: "a\u202E\u3164.pdf" },
  ]);
  assert.match(lines[0] ?? "", /^This will be refused: /u);
  // What nobody sees, or what turns the words after it, is spelled out.
  assert.match(lines[1] ?? "", /"a\\u202e\\u3164\.pdf"/u);
});

test("people in a comment are named whole, however long it is", async () => {
  const [line = ""] = await linesOf(contracts.describeCreateComment, [
    { ...onFile, content: `${LONG} +${BO} +${ADA}` },
  ]);
  assert.match(line, /naming "\+?bo@example\.com", "\+?ada@example\.com"/u);
});

/** A private account's address, put together so that it is nobody's. */
const PRIVATE_ACCOUNT = ["ada", "gmail.com"].join("@");

test("a call that says two things that do not go together is refused before the approval is spent", async () => {
  const share = { ...onFile, email: BO, role: "reader", type: "user" };
  const moving = { ...onFile, from_folder: "Plans", to_folder: TEAM };
  const asksApproval = {
    ...onFile,
    lock_file: false,
    on_change: "keep",
    reviewers: [BO],
  };
  for (const [contract, input] of [
    [contracts.createPermission, { ...share, email: undefined }],
    [contracts.createPermission, { ...share, domain: "example.com" }],
    [contracts.createPermission, { ...share, role: "owner" }],
    [contracts.createPermission, { ...share, allow_discovery: true }],
    [contracts.createPermission, { ...share, message: "x", notify: false }],
    // What Google does when one of these is left out would not be in the line.
    [contracts.createPermission, { ...onFile, role: "reader", type: "anyone" }],
    [
      contracts.createPermission,
      { ...onFile, domain: "example.com", role: "reader", type: "domain" },
    ],
    [
      contracts.createPermission,
      {
        ...onFile,
        allow_discovery: false,
        expires_at: AT,
        role: "reader",
        type: "anyone",
      },
    ],
    [contracts.startApproval, { ...asksApproval, lock_file: undefined }],
    [contracts.startApproval, { ...asksApproval, on_change: undefined }],
    [
      contracts.resolveAccessProposal,
      {
        ...onFile,
        action: "accept",
        id: "q1",
        recipient: BO,
        requester: BO,
        roles: ["reader"],
      },
    ],
    [contracts.createPermission, { ...share, expires_at: "tomorrow" }],
    [contracts.createPermission, { ...share, expires_at: "2026-02-30T00:00Z" }],
    [
      contracts.createPermission,
      { ...share, role: "owner", transfer_ownership: true, type: "group" },
    ],
    [contracts.updatePermission, { ...permission, expires_now: ENDS }],
    [
      contracts.updatePermission,
      {
        ...permission,
        // A looser reading takes words in brackets for no part of the time.
        expires_now: "31 Dec 2026 17:00:00 GMT (it ends anyway)",
        remove_expiration: true,
      },
    ],
    [
      contracts.updatePermission,
      { ...permission, ...giving, expires_now: ENDS, owner_now: undefined },
    ],
    [
      contracts.createPermission,
      { ...share, ...giving, owner_now: PRIVATE_ACCOUNT },
    ],
    [
      contracts.updatePermission,
      {
        ...permission,
        ...giving,
        expires_now: ENDS,
        owner_now: PRIVATE_ACCOUNT,
      },
    ],
    [contracts.updateAnyFile, { ...onFile, trashed: true }],
    [contracts.deleteDrive, DRIVE],
    [contracts.deleteDrive, { ...DRIVE, as_admin: true, files_in_bin: 4 }],
    [contracts.deleteDrive, { ...DRIVE, files_in_bin: 4 }],
    [
      contracts.deleteDrive,
      { ...DRIVE, as_admin: true, bin_fingerprint: FINGERPRINT },
    ],
    // Google publishes later edits of these whatever the call says.
    ...["drawing", "presentation"].map(
      (kind) =>
        [
          contracts.updateAnyRevision,
          {
            ...version,
            mime_type: `application/vnd.google-apps.${kind}`,
            publish_auto: false,
            published: true,
          },
        ] as const
    ),
    [contracts.updateAnyFile, { ...onFile, from_drive: "Team", locked: true }],
    [contracts.updateAnyFile, { ...onFile, locked: true, to_drive: "Team" }],
    // A move goes alone, and says whose it was only where that changes.
    [contracts.updateAnyFile, { ...moving, locked: true }],
    [contracts.updateAnyFile, { ...onFile, locked: true, owner_now: BO }],
    [
      contracts.updateAnyFile,
      { ...moving, from_drive: "Family", owner_now: BO, to_drive: "Team" },
    ],
    // Google's API refuses it, so the contract does.
    [
      contracts.updateAnyFile,
      { ...moving, mime_type: FOLDER, to_drive: "Team" },
    ],
    [contracts.createComment, { ...onFile, content: `${ADA}@example.org` }],
    [contracts.updateAnyRevision, version],
    [contracts.updateAnyRevision, { ...version, published: true }],
    [
      contracts.updateAnyRevision,
      { ...version, keep_forever: false, published: false },
    ],
    [contracts.updateAnyFile, onFile],
    [contracts.updateAnyFile, { ...onFile, to_folder: TEAM }],
    [contracts.reassignApproval, approval],
    [contracts.emptyTrash, { files: 0, fingerprint: FINGERPRINT, latest: [] }],
    [
      contracts.emptyTrash,
      { drive_id: "sd1", files: 4, fingerprint: FINGERPRINT, latest: [] },
    ],
    [contracts.deleteDrive, { ...DRIVE, with_items: true }],
    [contracts.updateAnyDrive, DRIVE],
    [
      contracts.createReply,
      { ...onFile, comment_by: ADA, comment_id: "c1", comment_text: "x" },
    ],
    [
      contracts.modifyLabels,
      { ...onFile, changes: [{ label_id: "l", other: 1 }] },
    ],
    [
      contracts.modifyLabels,
      { ...onFile, changes: [{ label_id: "l", remove: true }] },
    ],
    [
      contracts.modifyLabels,
      { ...onFile, changes: [{ goes: [], label_id: "l" }] },
    ],
    [
      contracts.modifyLabels,
      {
        ...onFile,
        changes: [{ fields: [{ field_id: "f1", users: [] }], label_id: "l" }],
      },
    ],
    ...[
      [{ field_id: "f1", goes: [], users: [] }],
      [{ field_id: "f1", goes: [], texts: ["a"], unset: true }],
      [
        { field_id: "f1", goes: [], texts: ["a"] },
        { field_id: "f1", goes: ["a"], unset: true },
      ],
    ].map(
      (fields) =>
        [
          contracts.modifyLabels,
          { ...onFile, changes: [{ fields, label_id: "l" }] },
        ] as const
    ),
    [
      contracts.modifyLabels,
      { ...onFile, changes: [{ label_id: "l" }, { label_id: "l" }] },
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(untyped(contract), given(input));
    assert.ok(failure !== undefined, JSON.stringify(input));
    assert.ok(!(failure instanceof contracts.NeedsPersonApproval));
    assert.equal(sent.length, 0, JSON.stringify(input));
  }
});

const PEOPLE = "People with the new folder get it, others may lose it";
const ENDS_RULES = `The old drive's rules end: whoever it was shared with may get it back. ${PEOPLE}`;

test("what changes hands is said as it is: a folder without its files, a file to an organisation or out of one", async () => {
  const lines = await linesOf(contracts.describeCreatePermission, [
    {
      ...onFile,
      ...giving,
      email: BO,
      file_name: "Plans",
      mime_type: FOLDER,
      type: "user",
    },
  ]);
  assert.deepEqual(lines, [
    `GIVE AWAY the folder "Plans" of "${ADA}" to "${BO}", who then owns it, not the files in it, but can edit them: only they can give it back. They get an email. As default account`,
  ]);
  const move = {
    ...onFile,
    from_folder: "Home",
    to_folder: { id: "org", name: "Costs" },
  };
  const moved = await linesOf(contracts.describeUpdateAnyFile, [
    { ...move, to_drive: "Team" },
    { ...move, owner_now: BO, to_drive: "Team" },
    { ...move, to_drive: null },
    { ...move, from_drive: "Family" },
    { ...move, from_drive: "Family", mime_type: FOLDER, to_drive: "Team" },
  ]);
  const of = 'Move the Drive file "report.pdf" from "Home"';
  assert.deepEqual(moved, [
    `${of} to "Costs" in shared drive "Team", whose ORGANISATION OWNS IT then. ${PEOPLE}. As default account`,
    `${of} to "Costs" in shared drive "Team", whose ORGANISATION OWNS IT then, no longer "${BO}". ${PEOPLE}. As default account`,
    `${of} to "Costs" in a shared drive whose name this account can't see, whose ORGANISATION OWNS IT then. ${PEOPLE}. As default account`,
    `${of} in shared drive "Family" to "Costs": YOU OWN IT then. ${ENDS_RULES}. As default account`,
    'Move the folder "report.pdf" and all in it from "Home" in "Family" to "Costs" in "Team", which OWNS IT. Old rules end: the new folder\'s people and who had it may get it, others lose it. As default account',
  ]);
});

const ORDINARY = {
  file_id: "file1",
  file_name: "2026-12-24 Offer Example Ltd signed v2.pdf",
  from_folder: "Finance",
  mime_type: PDF,
  to_folder: { id: "org", name: "Planning 2027" },
};
const long = { account: "a".repeat(25) };

test.each([
  ["within My Drive or one shared drive", long],
  ["into a shared drive", { ...long, to_drive: "Marketing Team" }],
  ["out to My Drive", { ...long, from_drive: "Marketing Team" }],
  ["within My Drive, a colleague's", { ...long, owner_now: BO }],
  [
    "into a shared drive, a colleague's",
    { ...long, owner_now: BO, to_drive: "Marketing Team" },
  ],
  [
    "between two, from the default account",
    { from_drive: "Marketing Team", to_drive: "Sales" },
  ],
])(
  "a move with ordinary names fits what a person is shown: %s",
  async (_, move) => {
    const [line = ""] = await linesOf(contracts.describeUpdateAnyFile, [
      { ...ORDINARY, ...move },
    ]);
    assert.match(line, /^Move the Drive file "2026-12-24 Offer/u);
    assert.ok(line.length <= 256, line);
  }
);

test("a move whose names do not fit is refused with the way out", async () => {
  const move = {
    ...ORDINARY,
    ...long,
    from_drive: "Marketing Team",
    to_drive: "Sales",
  };
  const { failure, sent } = await asked(untyped(contracts.updateAnyFile), move);
  assert.match(String(failure), /: do this move in Google Drive/u);
  assert.equal(sent.length, 0);
  const [line] = await linesOf(contracts.describeUpdateAnyFile, [move]);
  assert.match(
    line ?? "",
    /^This will be refused: .*do this move in Google Drive/u
  );
});

test("whoever is taken off a folder keeps what they were given in it", async () => {
  const folder = { ...permission, file_name: "Plans", mime_type: FOLDER };
  assert.deepEqual(
    await linesOf(contracts.describeDeletePermission, [folder]),
    [
      `Stop sharing the folder "Plans" with "${BO}", who may read now. What is in it goes too, except what they were given there directly. As default account`,
    ]
  );
});

const ROLES = {
  organizer: "do everything, sharing included (manager)",
  reader: "read",
  writer: "edit (and share unless forbidden)",
} as const;
const LATER = "2027-01-31T17:00:00Z";

/** What is changed on a folder, and what the line says of now and then. */
const CHANGED = [
  [
    "a role raised",
    { expires_now: null, role: "writer" },
    `${ROLES.reader} now; ${ROLES.writer} then`,
  ],
  [
    "a role lowered",
    { expires_now: null, role: "reader", role_now: "writer" },
    `${ROLES.writer} now; ${ROLES.reader} then`,
  ],
  [
    "an end set",
    { expires_at: AT, expires_now: null },
    `${ROLES.reader} now; the same then, until ${AT}`,
  ],
  [
    "an end removed",
    { expires_now: AT, remove_expiration: true },
    `${ROLES.reader} now, until ${AT}; the same then, with no end`,
  ],
  [
    "an end postponed",
    { expires_at: LATER, expires_now: AT },
    `${ROLES.reader} now, until ${AT}; the same then, until ${LATER}`,
  ],
] as const;

test.each(CHANGED)(
  "a change reaches everything in a folder, and what was given there directly stays: %s",
  async (_, change, says) => {
    const input = { ...permission, file_name: "Plans", ...change };
    const lines = await linesOf(contracts.describeUpdatePermission, [
      { ...input, mime_type: FOLDER },
      input,
    ]);
    assert.deepEqual(lines, [
      `Change what "${BO}" may do with the folder "Plans" with everything in it: ${says}. What they were given in it directly stays. As default account`,
      `Change what "${BO}" may do with the Drive file "Plans": ${says}. As default account`,
    ]);
  }
);

test("a manager's new role in a shared drive fits with ordinary names", async () => {
  const drive = {
    ...permission,
    account: "a".repeat(25),
    expires_now: null,
    file_name: "Marketing Team",
    is_drive: true,
    mime_type: FOLDER,
    role: "fileOrganizer",
    role_now: "organizer",
    whom: "maria.gonzalez-smith@example.com",
  } as const;
  const [line = "", ends] = await linesOf(contracts.describeUpdatePermission, [
    drive,
    { ...drive, account: "work", expires_at: AT, role: "reader" },
  ]);
  assert.match(line, /^Change what .* then, direct access stays\. As/u);
  // Google does not say what somebody loses in a shared drive when their time in it ends.
  assert.match(ends ?? "", /; read then, until [^ ]+Z\. As account "work"$/u);
});

test("two long times leave room for a folder's name", async () => {
  const [line = ""] = await linesOf(contracts.describeUpdatePermission, [
    {
      ...permission,
      expires_at: AT,
      expires_now: ENDS,
      file_name: "Offers and contracts",
      mime_type: FOLDER,
      role: "writer",
    },
  ]);
  assert.match(line, /"Offers and contracts" with everything in it: read now/u);
});

test("a folder goes into the bin with what is in it", async () => {
  const [line] = await linesOf(contracts.describeUpdateAnyFile, [
    {
      ...onFile,
      file_name: "Plans",
      mime_type: FOLDER,
      restorable: true,
      trashed: true,
    },
  ]);
  assert.equal(
    line,
    'For the folder "Plans": put it in the bin with everything in it that this account or its shared drive owns, gone for good after 30 days for everyone who has it; this account can take it out until then. As default account'
  );
});

/** Where a file is and goes, and what the call then has to say of whose it is. */
const MOVES = [
  ["into a shared drive", undefined, "org", { to_drive: "Team" }],
  ["out of a shared drive", "sd2", "team", { from_drive: "Family" }],
  [
    "from one shared drive to another",
    "sd2",
    "org",
    { from_drive: "Family", to_drive: "Team" },
  ],
  ["within a shared drive", "sd1", "org", {}],
  ["between folders in no shared drive", undefined, "team", {}],
] as const;

test.each(MOVES)(
  "a file moves %s once the call says whose it is then, and not when it says otherwise",
  async (_, driveId, id, drives) => {
    const input = {
      ...onFile,
      from_folder: "Plans",
      to_folder: { id, name: THERE[`files/${id}`].name },
    };
    const there = {
      "drives/sd2": { ...THERE["drives/sd1"], id: "sd2", name: "Family" },
      "files/file1": { ...THERE["files/file1"], driveId },
    };
    for (const said of MOVES.map((move) => move[3])) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
      const { changes, failure } = await asked(
        contracts.updateAnyFile,
        { ...input, ...said },
        { there }
      );
      const isSo = JSON.stringify(said) === JSON.stringify(drives);
      assert.equal(changes.length, isSo ? 1 : 0, JSON.stringify(said));
      assert.equal(failure instanceof contracts.NotWhatWasApproved, !isSo);
    }
  }
);

/** The file moved into the shared drive, `file1` and the rest as `there` has them. */
const intoDrive = async (
  said: Readonly<Record<string, string | null>>,
  there: There = {}
) =>
  await asked(
    contracts.updateAnyFile,
    {
      ...onFile,
      from_folder: "Plans",
      to_folder: { id: "org", name: "Company" },
      ...said,
    },
    { there }
  );

test("somebody else's file goes to an organisation only when the call names them", async () => {
  const theirs = {
    "files/file1": {
      ...THERE["files/file1"],
      ownedByMe: false,
      owners: [{ emailAddress: BO }],
    },
  };
  const named = await intoDrive({ owner_now: BO, to_drive: "Team" }, theirs);
  assert.equal(named.changes.length, 1, String(named.failure));
  for (const [said, there] of [
    [{ to_drive: "Team" }, theirs],
    [{ owner_now: ADA, to_drive: "Team" }, theirs],
    // It is the account's own.
    [{ owner_now: ADA, to_drive: "Team" }, {}],
    [{ owner_now: BO }, theirs],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { changes, failure } = await intoDrive(said, there);
    assert.ok(failure instanceof contracts.NotWhatWasApproved);
    assert.equal(changes.length, 0);
  }
});

test("somebody else's file moves within My Drive only when the call names them", async () => {
  const theirs = {
    ...THERE["files/file1"],
    ownedByMe: false,
    owners: [{ emailAddress: BO }],
  };
  const move = { ...onFile, from_folder: "Plans", to_folder: TEAM };
  const there = { "files/file1": theirs };
  const said = await asked(
    contracts.updateAnyFile,
    { ...move, owner_now: BO },
    { there }
  );
  assert.equal(said.changes.length, 1, String(said.failure));
  const unsaid = await asked(contracts.updateAnyFile, move, { there });
  assert.ok(unsaid.failure instanceof contracts.NotWhatWasApproved);
  assert.match(
    String(unsaid.failure),
    /give owner_now, as google-drive::permissions::list/u
  );
  assert.equal(unsaid.changes.length, 0);
});

test("a shared drive goes unnamed only when Drive keeps its name from the account", async () => {
  const hidden = { "drives/sd1": undefined };
  const unnamed = await intoDrive({ to_drive: null }, hidden);
  assert.equal(unnamed.changes.length, 1, String(unnamed.failure));
  for (const [said, there] of [
    [{ to_drive: null }, {}],
    [{ to_drive: "Team" }, hidden],
    [{}, hidden],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { changes, failure } = await intoDrive(said, there);
    assert.ok(failure instanceof contracts.NotWhatWasApproved);
    assert.equal(changes.length, 0);
  }
});

test("a file leaves the shared drives only for a folder of the account's own", async () => {
  const { changes, failure } = await asked(
    contracts.updateAnyFile,
    { ...onFile, from_drive: "Team", from_folder: "Plans", to_folder: TEAM },
    {
      there: {
        "files/file1": { ...THERE["files/file1"], driveId: "sd1" },
        "files/team": { ...THERE["files/team"], ownedByMe: false },
      },
    }
  );
  assert.match(String(failure), /a folder of the account's own first/u);
  assert.equal(changes.length, 0);
});

test("a shared drive is called one, and leaving it takes what was shared in it too", async () => {
  const input = {
    file_id: "sd1",
    file_name: "Team",
    id: "p1",
    is_drive: true,
    mime_type: FOLDER,
    role_now: "reader",
    whom: BO,
  } as const;
  const there = {
    "files/sd1/permissions/p1": THERE["files/file1/permissions/p1"],
  };
  assert.deepEqual(await linesOf(contracts.describeDeletePermission, [input]), [
    `Stop sharing the shared drive "Team" with "${BO}", who may read now and also loses what was shared with them in it. As default account`,
  ]);
  const { changes } = await asked(contracts.deletePermission, input, { there });
  assert.equal(changes.length, 1);
  const { is_drive: _, ...unsaid } = input;
  const { changes: none, failure } = await asked(
    contracts.deletePermission,
    unsaid,
    { there }
  );
  assert.ok(failure instanceof contracts.NotWhatWasApproved);
  assert.equal(none.length, 0);
});

test("a rule lifted says who gets back in at once", async () => {
  const lines = await linesOf(
    contracts.describeUpdateAnyDrive,
    [{ domain_users_only: false }, { members_only: false }].map(
      (restrictions) => ({ ...DRIVE, restrictions })
    )
  );
  assert.deepEqual(lines, [
    'Shared drive "Team": people outside the organisation may be given access, and whoever had it before gets it back. As default account',
    'Shared drive "Team": people who are not members may be given its files, and whoever had them before gets them back. As default account',
  ]);
});

test("an access whose role alone changes still ends when it did", async () => {
  const change = { ...permission, role: "writer" } as const;
  const lines = await linesOf(contracts.describeUpdatePermission, [
    { ...change, expires_now: ENDS },
    { ...change, expires_now: null },
  ]);
  assert.match(lines[0] ?? "", new RegExp(`then, still until ${ENDS}`, "u"));
  assert.match(lines[1] ?? "", /\) then\. As/u);
});

test("deleting a folder says whose files go with it, shared ones too", async () => {
  const folder = { id: "mine", mime_type: FOLDER, name: "Plans" };
  const lines = await linesOf(contracts.describeDeleteFile, [
    { ...folder, others_have_it: false },
    { ...folder, others_have_it: true },
  ]);
  assert.deepEqual(lines, [
    'DELETE FOR GOOD, not to the bin, the folder "Plans" with EVERYTHING in it that this account or its shared drive owns, shared or not. As default account',
    'DELETE FOR GOOD, not to the bin, the folder "Plans" with EVERYTHING in it that this account or its shared drive owns, shared or not, for the others who have it too. As default account',
  ]);
});

test("a shared drive with one file in its bin says so", async () => {
  const [line] = await linesOf(contracts.describeDeleteDrive, [
    { ...DRIVE, bin_fingerprint: FINGERPRINT, files_in_bin: 1 },
  ]);
  assert.match(line ?? "", /"Team" and the one file in its bin, for/u);
});

/** Drive with a lock on the file, and a limit on everyone's downloads. */
const lockedBy = (restriction: Said) => ({
  there: {
    "files/file1": {
      ...THERE["files/file1"],
      contentRestrictions: [{ readOnly: true, ...restriction }],
      downloadRestrictions: {
        itemDownloadRestriction: {
          restrictedForReaders: true,
          restrictedForWriters: true,
        },
      },
    },
  },
});

test("the owner's lock stays theirs when it is written anew, and the answer says what was", async () => {
  const anew = await asked(
    contracts.updateAnyFile,
    { ...onFile, lock_reason: "Final", locked: true, viewers_can_copy: true },
    lockedBy({ ownerRestricted: true })
  );
  assert.deepEqual(anew.changes[0]?.body, {
    contentRestrictions: [
      { ownerRestricted: true, readOnly: true, reason: "Final" },
    ],
    copyRequiresWriterPermission: false,
  });
  assert.ok(anew.result._tag === "Success");
  // As Drive has it by then, and not only as it was asked for.
  assert.equal(anew.result.success.lock_owner_only, false);
  assert.deepEqual(anew.result.success.before, {
    editors_can_copy: false,
    lock_owner_only: true,
    lock_reason: null,
    locked: true,
    viewers_can_copy: false,
  });
  const unsaid = await asked(
    contracts.updateAnyFile,
    { ...onFile, locked: false },
    lockedBy({})
  );
  assert.deepEqual(unsaid.changes[0]?.body, {
    contentRestrictions: [{ readOnly: false }],
  });
  assert.ok(unsaid.result._tag === "Success");
  assert.equal(unsaid.result.success.before.lock_owner_only, null);
});

test("a file locked again keeps the reason it has, unless another is given", async () => {
  const there = lockedBy({ ownerRestricted: true, reason: "Final" });
  for (const [reworded, reason] of [
    [{}, "Final"],
    [{ lock_reason: "Signed" }, "Signed"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { changes, result } = await asked(
      contracts.updateAnyFile,
      { ...onFile, ...reworded, locked: true },
      there
    );
    assert.deepEqual(changes[0]?.body, {
      contentRestrictions: [{ ownerRestricted: true, readOnly: true, reason }],
    });
    assert.ok(result._tag === "Success");
    assert.equal(result.success.before.lock_reason, "Final");
  }
});

test("a file is not locked again where Drive does not say whose lock it has, and a new lock is", async () => {
  const locking = { ...onFile, locked: true };
  const unsaid = await asked(contracts.updateAnyFile, locking, lockedBy({}));
  assert.match(String(unsaid.failure), /the person does it in Google Drive/u);
  assert.equal(unsaid.changes.length, 0);
  const made = await asked(contracts.updateAnyFile, locking);
  assert.deepEqual(made.changes[0]?.body, {
    contentRestrictions: [{ readOnly: true }],
  });
});

test("a label's line says what goes in its long words too, and with ids as long as Google's", async () => {
  const id = "KtRMTy1Q9zMxkeVnM9CwJx8GkTKpaHtSOLKRNNEbbFcb";
  const set = (label_id: string) => ({
    ...onFile,
    changes: [
      { fields: [{ field_id: "f1", goes: [BO], users: [ADA] }], label_id },
    ],
  });
  const lines = await linesOf(contracts.describeModifyLabels, [
    set("l1"),
    set(id),
    { ...onFile, changes: [{ goes: [], label_id: "l1", remove: true }] },
  ]);
  const rules = "The organisation's rules for labels may act on that";
  assert.deepEqual(lines, [
    `On the Drive file "report.pdf", by the ids Google gives: put on the label "l1", field "f1" becomes the person "${ADA}", NO LONGER "${BO}". ${rules}. As default account`,
    `On the Drive file "report.pdf": label "${id}", field "f1" becomes the person "${ADA}", NO LONGER "${BO}". Rules for labels may act on it. As default account`,
    `On the Drive file "report.pdf", by the ids Google gives: take off the label "l1", which says nothing. ${rules}. As default account`,
  ]);
});

test("what a label's field said is handed back, since Drive puts the new values in its place", async () => {
  const input = {
    ...onFile,
    changes: [
      {
        fields: [{ field_id: "f1", goes: [BO], users: [ADA] }],
        label_id: "l1",
      },
      { goes: ["Q1"], label_id: "l2", remove: true },
    ],
  };
  const relabel = async (user: Readonly<Record<string, string>>) =>
    await asked(contracts.modifyLabels, input, {
      there: {
        "files/file1/listLabels": {
          labels: [
            {
              fields: { f1: { user: [user], valueType: "user" } },
              id: "l1",
              revisionId: "r1",
            },
            { fields: { f7: { text: ["Q1"], valueType: "text" } }, id: "l2" },
            { fields: {}, id: "l3" },
          ],
        },
      },
    });
  const { changes, result } = await relabel({ emailAddress: BO });
  assert.equal(changes.length, 1);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, [
    {
      fields: [{ id: "f1", type: "user", values: [BO] }],
      id: "l1",
      revision_id: "r1",
    },
    {
      fields: [{ id: "f7", type: "text", values: ["Q1"] }],
      id: "l2",
      revision_id: null,
    },
  ]);
  const unnamed = await relabel({ displayName: "Bo" });
  assert.match(String(unnamed.failure), /could not be handed back/u);
  assert.equal(unnamed.changes.length, 0);
});

test("a label's person stays in other capitals too, and a label the file does not have is not taken off", async () => {
  const there = {
    "files/file1/listLabels": {
      labels: [
        {
          fields: { f1: { user: [{ emailAddress: ADA }], valueType: "user" } },
          id: "l1",
        },
      ],
    },
  };
  const people = [ADA.toUpperCase(), BO];
  const { changes, failure } = await asked(
    contracts.modifyLabels,
    { ...onFile, ...field({ users: people }) },
    { there }
  );
  assert.equal(changes.length, 1, String(failure));
  const gone = await asked(
    contracts.modifyLabels,
    { ...onFile, changes: [{ goes: [], label_id: "l9", remove: true }] },
    { there }
  );
  assert.match(String(gone.failure), /does not have the label/u);
  assert.equal(gone.changes.length, 0);
});

test("a change of labels too long to read says what to do instead", async () => {
  const people = Array.from(
    { length: 9 },
    (_, at) => `person${at}@example.com`
  );
  const crowded = { field_id: "f1", goes: [BO], users: people };
  const alone = { ...onFile, changes: [label({ fields: [crowded] })] };
  for (const [input, instead] of [
    [alone, /the person changes this one in Google Drive/u],
    [
      { ...onFile, changes: [...alone.changes, { label_id: "l2" }] },
      /change one label, and one field of it, in a call/u,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(
      untyped(contracts.modifyLabels),
      input
    );
    assert.match(String(failure), instead);
    assert.equal(sent.length, 0);
  }
});

test("a file already in the folder is not moved out of it", async () => {
  const { changes, failure } = await asked(contracts.updateAnyFile, {
    ...onFile,
    from_folder: "Plans",
    to_folder: { id: "mine", name: "Plans" },
  });
  assert.match(String(failure), /in that folder already/u);
  assert.equal(changes.length, 0);
  // My Drive by its other name.
  const root = await asked(
    contracts.updateAnyFile,
    {
      ...onFile,
      from_folder: "Plans",
      to_folder: { id: "root", name: "Plans" },
    },
    { there: { "files/root": THERE["files/mine"] } }
  );
  assert.match(String(root.failure), /in that folder already/u);
  assert.equal(root.changes.length, 0);
});

test("a bin with other files than were counted is not emptied, though number and names are the same", async () => {
  const names = ["Old plan", "Draft", "Notes", "Older"];
  const { changes, failure } = await asked(
    contracts.emptyTrash,
    { files: 4, fingerprint: FINGERPRINT, latest: names.slice(0, 3) },
    {
      there: {
        files: {
          files: names.map((name, at) => ({
            id: at === 3 ? "b5" : `b${at + 1}`,
            name,
          })),
        },
      },
    }
  );
  assert.ok(failure instanceof contracts.NotWhatWasApproved);
  assert.equal(changes.length, 0);
});

test("the line of a full bin leaves out names rather than make them say nothing", async () => {
  const [line = ""] = await linesOf(contracts.describeEmptyTrash, [
    {
      account: "a".repeat(20),
      drive_id: "sd1",
      drive_name: "d".repeat(30),
      files: 9,
      fingerprint: FINGERPRINT,
      latest: [LONG, LONG, LONG],
    },
  ]);
  assert.match(line, /"Road trip Road trip/u);
  assert.match(line, /[78] more/u);
  assert.ok(line.length <= 256, line);
});
