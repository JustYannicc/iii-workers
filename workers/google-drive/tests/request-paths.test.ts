// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of each, through connect's stand-in. Those that ask first are in
// asks.test.ts.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  copyFile,
  createDrive,
  createFile,
  cseKeyService,
  downloadFile,
  downloadRevision,
  generateIds,
  getAbout,
  getAccessProposal,
  getApp,
  getApproval,
  getComment,
  getDrive,
  getFile,
  getOperation,
  getPermission,
  getReply,
  getRevision,
  hideDrive,
  listAccessProposals,
  listApprovals,
  listApps,
  listChanges,
  listComments,
  listDrives,
  listLabels,
  listPermissions,
  listReplies,
  listRevisions,
  readFile,
  startChanges,
  unhideDrive,
  updateDrive,
  updateFile,
  updateRevision,
  uploadFile,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";

// Ids are letters, digits, _ and - (the contracts' Id), so nothing in them needs encoding.
const FILE = "1Fi_le-A";
const DOC = "1Do_c-B";
const SHORTCUT = "1Sh_ort-C";
const TEXT = "1Te_xt-D";
const ID = "Ab_1-z";

/** A file's metadata as Drive answers it: an image unless its id says otherwise. */
const fileOf = (id: string) => ({
  id,
  mimeType:
    {
      [DOC]: "application/vnd.google-apps.document",
      [SHORTCUT]: "application/vnd.google-apps.shortcut",
      root: "application/vnd.google-apps.folder",
      [TEXT]: "text/plain",
    }[id] ?? "image/png",
  modifiedTime: "2026-12-01T09:00:00.000Z",
  name: "Q3 plan/draft",
  shared: false,
  shortcutDetails: { targetId: DOC },
});

/** Drive: bytes when asked for them, a file's or a version's metadata, else an empty object. */
const drive = (sent: Sent): Answer => {
  if (sent.answer === "base64") {
    return { body: "SGk=", content_type: "image/png", status: 200 };
  }
  if (sent.query?.alt === "media" || sent.path.endsWith("/export")) {
    return { body: "Hi", status: 200 };
  }
  if (/\/drives\/[\w-]+$/u.test(sent.path)) {
    return { body: { id: ID, name: "Q3 plan/draft" }, status: 200 };
  }
  if (sent.query?.fields === "id,mimeType,size") {
    return { body: { id: ID, mimeType: "image/png" }, status: 200 };
  }
  const file = /^\/drive\/v3\/files\/(?<id>[\w-]+)$/u.exec(sent.path)?.groups
    ?.id;
  return {
    body: file === undefined || sent.method !== "GET" ? {} : fileOf(file),
    status: 200,
  };
};

// The fields each kind of request asks Drive for, as they go out in the query.
const DETAILS =
  "id%2Cname%2CmimeType%2CmodifiedTime%2CwebViewLink%2Cparents%2Cstarred%2Ctrashed%2Cdescription%2CdriveId%2CcreatedTime%2CviewedByMeTime%2Csize%2CownedByMe%2Cshared%2CfolderColorRgb%2CwritersCanShare%2CcopyRequiresWriterPermission%2CcontentRestrictions%28readOnly%29%2CshortcutDetails%28targetId%29";
const WITH_LOCK = DETAILS.replace(
  "%28readOnly%29",
  "%28ownerRestricted%2CreadOnly%2Creason%29"
);
const COMMENT =
  "id%2Cauthor%2Ccontent%2CcreatedTime%2CmodifiedTime%2Cresolved%2Cdeleted%2CquotedFileContent%2Creplies%28id%2Cauthor%2Ccontent%2CcreatedTime%2CmodifiedTime%2Caction%2Cdeleted%29";
const APPROVAL =
  "approvalId%2CtargetFileId%2CcreateTime%2CmodifyTime%2CcompleteTime%2CdueTime%2Cstatus%2Cinitiator%2CreviewerResponses%2CapprovedRevisionId";
const PERMISSION =
  "id%2Ctype%2Crole%2CemailAddress%2Cdomain%2CdisplayName%2CallowFileDiscovery%2CexpirationTime%2CpendingOwner";
const REVISION =
  "id%2CmimeType%2CmodifiedTime%2CkeepForever%2Cpublished%2ClastModifyingUser%2CoriginalFilename%2Csize";
const META =
  "id%2Cname%2CmimeType%2CmodifiedTime%2CwebViewLink%2CshortcutDetails%28targetId%29";
const REPLY =
  "id%2Cauthor%2Ccontent%2CcreatedTime%2CmodifiedTime%2Caction%2Cdeleted";
const DRIVE = "id%2Cname%2CcolorRgb%2CcreatedTime%2Chidden%2Crestrictions";

const onFile = { file_id: FILE, id: ID };
const onReply = { comment_id: "Co_1-y", file_id: FILE, id: ID };

/** A case: what it is, the call, and the lines it sends, in order. */
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting the account",
    call(getAbout, {}),
    [
      "GET /drive/v3/about?fields=user%2CstorageQuota%2CmaxUploadSize%2CcanCreateDrives",
    ],
  ],
  ["listing apps", call(listApps, {}), ["GET /drive/v3/apps"]],
  ["getting an app", call(getApp, { id: ID }), ["GET /drive/v3/apps/Ab_1-z"]],
  [
    "starting changes",
    call(startChanges, {}),
    ["GET /drive/v3/changes/startPageToken?supportsAllDrives=true"],
  ],
  [
    "starting a drive's changes",
    call(startChanges, { drive_id: ID }),
    [
      "GET /drive/v3/changes/startPageToken?driveId=Ab_1-z&supportsAllDrives=true",
    ],
  ],
  [
    "listing changes",
    call(listChanges, { page_token: "a b+c/d" }),
    [
      "GET /drive/v3/changes?fields=nextPageToken%2CnewStartPageToken%2Cchanges%28changeType%2Ctime%2Cremoved%2CfileId%2CdriveId%2Cfile%28id%2Cname%2CmimeType%2CmodifiedTime%2CwebViewLink%29%29&includeItemsFromAllDrives=true&pageToken=a+b%2Bc%2Fd&supportsAllDrives=true",
    ],
  ],
  [
    "getting an operation",
    call(getOperation, { name: ID }),
    ["GET /drive/v3/operations/Ab_1-z"],
  ],
  [
    "listing approvals",
    call(listApprovals, { file_id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A/approvals?fields=nextPageToken%2Citems%28${APPROVAL}%29`,
    ],
  ],
  [
    "getting an approval",
    call(getApproval, onFile),
    [`GET /drive/v3/files/1Fi_le-A/approvals/Ab_1-z?fields=${APPROVAL}`],
  ],
  [
    "downloading a file",
    call(downloadFile, { id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Fi_le-A?alt=media&supportsAllDrives=true",
    ],
  ],
  [
    "downloading a Google file",
    call(downloadFile, { id: DOC }),
    [
      `GET /drive/v3/files/1Do_c-B?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Do_c-B/export?mimeType=application%2Fpdf",
    ],
  ],
  [
    "downloading a shortcut",
    call(downloadFile, { id: SHORTCUT }),
    [
      `GET /drive/v3/files/1Sh_ort-C?fields=${META}&supportsAllDrives=true`,
      `GET /drive/v3/files/1Do_c-B?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Do_c-B/export?mimeType=application%2Fpdf",
    ],
  ],
  [
    "uploading a file",
    call(uploadFile, {
      base64: "SGk=",
      content_type: "text/plain",
      name: "Q3 plan/draft",
    }),
    [
      `POST /upload/drive/v3/files?fields=${DETAILS}&ignoreDefaultVisibility=true&supportsAllDrives=true&uploadType=multipart`,
    ],
  ],
  [
    "downloading a version",
    call(downloadRevision, onFile),
    [
      `GET /drive/v3/files/1Fi_le-A?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Fi_le-A/revisions/Ab_1-z?fields=id%2CmimeType%2Csize",
      "GET /drive/v3/files/1Fi_le-A/revisions/Ab_1-z?alt=media",
    ],
  ],
  [
    "listing comments",
    call(listComments, { file_id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A/comments?fields=nextPageToken%2Ccomments%28${COMMENT}%29`,
    ],
  ],
  [
    "getting a comment",
    call(getComment, onFile),
    [`GET /drive/v3/files/1Fi_le-A/comments/Ab_1-z?fields=${COMMENT}`],
  ],
  [
    "listing replies",
    call(listReplies, { comment_id: "Co_1-y", file_id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A/comments/Co_1-y/replies?fields=nextPageToken%2Creplies%28${REPLY}%29`,
    ],
  ],
  [
    "getting a reply",
    call(getReply, onReply),
    [
      `GET /drive/v3/files/1Fi_le-A/comments/Co_1-y/replies/Ab_1-z?fields=${REPLY}`,
    ],
  ],
  [
    "listing shared drives",
    call(listDrives, {}),
    [`GET /drive/v3/drives?fields=nextPageToken%2Cdrives%28${DRIVE}%29`],
  ],
  [
    "getting a shared drive",
    call(getDrive, { id: ID }),
    [`GET /drive/v3/drives/Ab_1-z?fields=${DRIVE}`],
  ],
  [
    "creating a shared drive",
    call(createDrive, { name: "Q3 plan/draft", request_id: "r1" }),
    [`POST /drive/v3/drives?fields=${DRIVE}&requestId=r1`],
  ],
  [
    "renaming a shared drive",
    call(updateDrive, { id: ID, name: "Q3 plan/draft" }),
    [
      `GET /drive/v3/drives/Ab_1-z?fields=${DRIVE}`,
      `PATCH /drive/v3/drives/Ab_1-z?fields=${DRIVE}`,
    ],
  ],
  [
    "hiding a shared drive",
    call(hideDrive, { id: ID }),
    [`POST /drive/v3/drives/Ab_1-z/hide?fields=${DRIVE}`],
  ],
  [
    "unhiding a shared drive",
    call(unhideDrive, { id: ID }),
    [`POST /drive/v3/drives/Ab_1-z/unhide?fields=${DRIVE}`],
  ],
  [
    "creating a folder",
    call(createFile, { name: "Q3 plan/draft", type: "folder" }),
    [
      `POST /drive/v3/files?fields=${DETAILS}&ignoreDefaultVisibility=true&supportsAllDrives=true`,
    ],
  ],
  [
    "renaming a file",
    call(updateFile, { id: FILE, name: "Q3 plan/draft" }),
    [
      `GET /drive/v3/files/1Fi_le-A?fields=${WITH_LOCK}%2Ccapabilities%28canTrash%2CcanUntrash%29%2CdownloadRestrictions%28itemDownloadRestriction%29&supportsAllDrives=true`,
      `PATCH /drive/v3/files/1Fi_le-A?fields=${WITH_LOCK}&supportsAllDrives=true`,
    ],
  ],
  [
    "copying a file",
    call(copyFile, { id: FILE }),
    [
      "GET /drive/v3/files/1Fi_le-A?fields=mimeType%2Cparents&supportsAllDrives=true",
      "GET /drive/v3/files/root?fields=driveId%2CmimeType%2Cshared&supportsAllDrives=true",
      `POST /drive/v3/files/1Fi_le-A/copy?fields=${DETAILS}&ignoreDefaultVisibility=true&supportsAllDrives=true`,
    ],
  ],
  [
    "generating ids",
    call(generateIds, {}),
    ["GET /drive/v3/files/generateIds?count=10&space=drive"],
  ],
  [
    "finding the key service",
    call(cseKeyService, { file_id: FILE }),
    ["GET /drive/v3/files/generateCseToken?fileId=1Fi_le-A"],
  ],
  [
    "listing labels",
    call(listLabels, { file_id: FILE }),
    ["GET /drive/v3/files/1Fi_le-A/listLabels"],
  ],
  [
    "getting a file",
    call(getFile, { id: FILE }),
    [`GET /drive/v3/files/1Fi_le-A?fields=${DETAILS}&supportsAllDrives=true`],
  ],
  [
    "reading a text file",
    call(readFile, { id: TEXT }),
    [
      `GET /drive/v3/files/1Te_xt-D?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Te_xt-D?alt=media&supportsAllDrives=true",
    ],
  ],
  [
    "reading a Google file",
    call(readFile, { id: DOC }),
    [
      `GET /drive/v3/files/1Do_c-B?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Do_c-B/export?mimeType=text%2Fmarkdown",
    ],
  ],
  [
    "reading a shortcut",
    call(readFile, { id: SHORTCUT }),
    [
      `GET /drive/v3/files/1Sh_ort-C?fields=${META}&supportsAllDrives=true`,
      `GET /drive/v3/files/1Do_c-B?fields=${META}&supportsAllDrives=true`,
      "GET /drive/v3/files/1Do_c-B/export?mimeType=text%2Fmarkdown",
    ],
  ],
  [
    "listing permissions",
    call(listPermissions, { file_id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A/permissions?fields=nextPageToken%2Cpermissions%28${PERMISSION}%2Cview%29&supportsAllDrives=true`,
    ],
  ],
  [
    "listing permissions with those of the published view",
    call(listPermissions, { file_id: FILE, published_view: true }),
    [
      `GET /drive/v3/files/1Fi_le-A/permissions?fields=nextPageToken%2Cpermissions%28${PERMISSION}%2Cview%29&includePermissionsForView=published&supportsAllDrives=true`,
    ],
  ],
  [
    "getting a permission",
    call(getPermission, onFile),
    [
      `GET /drive/v3/files/1Fi_le-A/permissions/Ab_1-z?fields=${PERMISSION}&supportsAllDrives=true`,
    ],
  ],
  [
    "listing access requests",
    call(listAccessProposals, { file_id: FILE }),
    ["GET /drive/v3/files/1Fi_le-A/accessproposals"],
  ],
  [
    "getting an access request",
    call(getAccessProposal, onFile),
    ["GET /drive/v3/files/1Fi_le-A/accessproposals/Ab_1-z"],
  ],
  [
    "listing versions",
    call(listRevisions, { file_id: FILE }),
    [
      `GET /drive/v3/files/1Fi_le-A/revisions?fields=nextPageToken%2Crevisions%28${REVISION}%29`,
    ],
  ],
  [
    "getting a version",
    call(getRevision, onFile),
    [`GET /drive/v3/files/1Fi_le-A/revisions/Ab_1-z?fields=${REVISION}`],
  ],
  [
    "keeping a version",
    call(updateRevision, { ...onFile, keep_forever: true }),
    [`PATCH /drive/v3/files/1Fi_le-A/revisions/Ab_1-z?fields=${REVISION}`],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, drive, {
      service: service.service,
    });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
