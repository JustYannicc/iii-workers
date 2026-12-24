// The worker behind stand-ins for connect and approval-gate, for the functions that ask, and Drive
// as they find it.
import { given } from "connect/service";
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
import type { Schema } from "effect";
import { askingOf } from "google-suite/testing";
import { serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { service } from "../src/service.ts";
import { served, USER } from "./harness.ts";

export const DOC = "application/vnd.google-apps.document";
export const FOLDER = "application/vnd.google-apps.folder";
export const PDF = "application/pdf";
const MADE_AT = "2026-12-08T10:00:00.000Z";

/** What Drive says of a thing, as JSON; a field that is undefined is not in its answer. */
export type Said = Readonly<Record<string, Schema.Json | undefined>>;
const file = (id: string, name: string, rest: Said = {}) => ({
  id,
  mimeType: PDF,
  modifiedTime: MADE_AT,
  name,
  ownedByMe: true,
  shared: false,
  trashed: false,
  ...rest,
});
const PERMISSION = {
  emailAddress: "bo@example.com",
  expirationTime: "2026-12-31T17:00:00.000Z",
  id: "p1",
  role: "reader",
  type: "user",
};
const APPROVAL = { approvalId: "a1", initiator: USER, status: "IN_PROGRESS" };
const reply = (id: string, content: string, rest: Said = {}) => ({
  author: USER,
  content,
  createdTime: MADE_AT,
  id,
  ...rest,
});
const YES = reply("r1", "Yes");
const COMMENT = {
  ...reply("c1", "Is this right?"),
  replies: [YES, reply("r2", "Sure"), reply("r3", "", { deleted: true })],
};
const VERSION = { id: "v1", mimeType: PDF, modifiedTime: MADE_AT };
const SHARED_DRIVE = { colorRgb: "#4285F4", id: "sd1", name: "Team" };

/** Drive's answers by path, below /drive/v3/. */
export type There = Readonly<Record<string, Said | undefined>>;
/** What google-drive::files::empty-trash::preview says of the ids of that bin. */
export const FINGERPRINT =
  "8260d59e4d25f701dd17d84ae428ab0612f6c062cf03a6750bca0343bc5c4b6a";
export const THERE = {
  "drives/sd1": SHARED_DRIVE,
  files: {
    files: ["Old plan", "Draft", "Notes", "List"].map((name, at) => ({
      id: `b${at + 1}`,
      name,
    })),
  },
  "files/doc1": file("doc1", "Garden plans", { mimeType: DOC }),
  "files/file1": file("file1", "report.pdf", {
    capabilities: { canUntrash: true },
    owners: [{ emailAddress: "ada@example.com" }],
    parents: ["mine"],
    shared: true,
    size: "2400000",
  }),
  "files/file1/accessproposals/q1": {
    createTime: MADE_AT,
    fileId: "file1",
    proposalId: "q1",
    recipientEmailAddress: "cy@example.com",
    requesterEmailAddress: "bo@example.com",
  },
  "files/file1/approvals/a1": APPROVAL,
  "files/file1/listLabels": {},
  "files/file1/comments/c1": COMMENT,
  "files/file1/comments/c1/replies/r1": YES,
  "files/file1/permissions/p1": PERMISSION,
  "files/file1/revisions/v1": VERSION,
  "files/from": file("from", "report-new.pdf", { size: "3" }),
  "files/mine": file("mine", "Plans", { mimeType: FOLDER }),
  "files/org": file("org", "Company", { driveId: "sd1", mimeType: FOLDER }),
  "files/sd1": file("sd1", "Drive", { driveId: "sd1", mimeType: FOLDER }),
  "files/team": file("team", "Team", { mimeType: FOLDER, shared: true }),
} satisfies There;

/** What a change answers: the kind of thing its path is about. */
const madeBy = (path: string) => {
  const kinds: readonly (readonly [string, Said])[] = [
    ["modifyLabels", {}],
    ["/replies", YES],
    ["/comments", COMMENT],
    ["/approvals", APPROVAL],
    ["/permissions", PERMISSION],
    ["/revisions", VERSION],
    ["drives/", SHARED_DRIVE],
  ];
  return (
    kinds.find(([part]) => path.includes(part))?.[1] ?? file("made", "Made")
  );
};

/** The bytes of "new". */
export const NEW = "bmV3";

const answering =
  (there: There) =>
  (sent: Sent): Answer => {
    if (sent.answer === "base64") {
      return { body: NEW, content_type: PDF, status: 200 };
    }
    const path = sent.path.replace(/^(?:\/upload)?\/drive\/v3\//u, "");
    const body = sent.method === "GET" ? there[path] : madeBy(path);
    // Drive says of what an account may not see that it is not there.
    return body === undefined
      ? { body: { error: { code: 404 } }, status: 404 }
      : { body: given(body), status: 200 };
  };

const gate = new GateStandIn();
export const worker = (there: There = {}, caller = "harness") =>
  withConnect(
    Layer.mergeAll(served, serve(gate.consume)),
    answering({ ...THERE, ...there }),
    { caller: { worker: caller }, service: service.service }
  );

export const asking = askingOf(gate, worker);
export const { asked, linesOf } = asking;
