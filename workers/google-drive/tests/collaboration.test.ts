// Approvals, comments, replies and versions: what each function asks Drive, and what it makes of
// Drive's documented answers.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  approveApproval,
  cancelApproval,
  commentApproval,
  createComment,
  createReply,
  declineApproval,
  deleteComment,
  deleteReply,
  deleteRevision,
  getApproval,
  getComment,
  getReply,
  getRevision,
  listApprovals,
  listComments,
  listReplies,
  listRevisions,
  reassignApproval,
  startApproval,
  updateComment,
  updateReply,
  updateRevision,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { ADA, expectCall, served, USER } from "./harness.ts";

// Approvals answer only the fields asked for.
const APPROVAL_FIELDS =
  "approvalId,targetFileId,createTime,modifyTime,completeTime,dueTime,status,initiator,reviewerResponses,approvedRevisionId";
const APPROVAL = {
  approvalId: "ap1",
  createTime: "2026-12-07T09:00:00Z",
  initiator: USER,
  kind: "drive#approval",
  modifyTime: "2026-12-07T09:00:00Z",
  reviewerResponses: [
    {
      kind: "drive#reviewerResponse",
      response: "NO_RESPONSE",
      reviewer: {
        ...USER,
        displayName: "Grace",
        emailAddress: "grace@example.com",
        me: false,
      },
    },
  ],
  status: "IN_PROGRESS",
  targetFileId: "file1",
};

await test("approvals: start with reviewers, then list, get, answer and reassign", async () => {
  const started = await expectCall(
    startApproval,
    {
      due_at: "2026-12-24T17:00:00Z",
      file_id: "file1",
      lock_file: true,
      on_change: "reset",
      reviewers: ["grace@example.com"],
    },
    APPROVAL,
    {
      body: {
        dueTime: "2026-12-24T17:00:00Z",
        fileContentChangeBehavior: "RESET_APPROVAL",
        lockFile: true,
        reviewerEmails: ["grace@example.com"],
      },
      method: "POST",
      path: "/drive/v3/files/file1/approvals:start",
      query: { fields: APPROVAL_FIELDS },
    }
  );
  assert.deepEqual(started, {
    approved_revision_id: null,
    completed_at: null,
    created_at: "2026-12-07T09:00:00Z",
    due_at: null,
    file_id: "file1",
    id: "ap1",
    initiator: ADA,
    modified_at: "2026-12-07T09:00:00Z",
    reviewers: [
      {
        response: "NO_RESPONSE",
        reviewer: { email: "grace@example.com", me: false, name: "Grace" },
      },
    ],
    status: "IN_PROGRESS",
  });
  const listed = await expectCall(
    listApprovals,
    { file_id: "file1", limit: 5 },
    { items: [APPROVAL], kind: "drive#approvalList" },
    {
      method: "GET",
      path: "/drive/v3/files/file1/approvals",
      query: {
        fields: `nextPageToken,items(${APPROVAL_FIELDS})`,
        pageSize: "5",
      },
    }
  );
  assert.equal(listed.approvals.length, 1);
  await expectCall(getApproval, { file_id: "file1", id: "ap1" }, APPROVAL, {
    method: "GET",
    path: "/drive/v3/files/file1/approvals/ap1",
  });
  for (const [spec, verb] of [
    [approveApproval, "approve"],
    [declineApproval, "decline"],
    [cancelApproval, "cancel"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time, in order.
    await expectCall(
      spec,
      { file_id: "file1", id: "ap1", message: "ok" },
      APPROVAL,
      {
        body: { message: "ok" },
        method: "POST",
        path: `/drive/v3/files/file1/approvals/ap1:${verb}`,
      }
    );
  }
  await expectCall(
    commentApproval,
    { file_id: "file1", id: "ap1", message: "Looks right" },
    APPROVAL,
    {
      body: { message: "Looks right" },
      method: "POST",
      path: "/drive/v3/files/file1/approvals/ap1:comment",
    }
  );
  await expectCall(
    reassignApproval,
    {
      add: ["alan@example.com"],
      file_id: "file1",
      id: "ap1",
      replace: [{ from: "grace@example.com", to: "edsger@example.com" }],
    },
    APPROVAL,
    {
      body: {
        addReviewers: [{ addedReviewerEmail: "alan@example.com" }],
        replaceReviewers: [
          {
            addedReviewerEmail: "edsger@example.com",
            removedReviewerEmail: "grace@example.com",
          },
        ],
      },
      method: "POST",
      path: "/drive/v3/files/file1/approvals/ap1:reassign",
    }
  );
});

const REPLY_FIELDS =
  "id,author,content,createdTime,modifiedTime,action,deleted";
const COMMENT_FIELDS = `id,author,content,createdTime,modifiedTime,resolved,deleted,quotedFileContent,replies(${REPLY_FIELDS})`;
const REPLY = {
  action: "resolve",
  author: USER,
  content: "Done.",
  createdTime: "2026-12-07T10:00:00Z",
  id: "r1",
  kind: "drive#reply",
  modifiedTime: "2026-12-07T10:00:00Z",
};
const COMMENT = {
  author: USER,
  content: "Check the totals",
  createdTime: "2026-12-07T09:00:00Z",
  id: "c1",
  kind: "drive#comment",
  modifiedTime: "2026-12-07T10:00:00Z",
  quotedFileContent: { mimeType: "text/html", value: "Total: 1200" },
  replies: [REPLY],
  resolved: true,
};

await test("comments: list, get, create with a quote, update and delete, always naming fields", async () => {
  const listed = await expectCall(
    listComments,
    { file_id: "file1", since: "2026-12-01T00:00:00Z" },
    { comments: [COMMENT], kind: "drive#commentList" },
    {
      method: "GET",
      path: "/drive/v3/files/file1/comments",
      query: {
        fields: `nextPageToken,comments(${COMMENT_FIELDS})`,
        startModifiedTime: "2026-12-01T00:00:00Z",
      },
    }
  );
  assert.deepEqual(listed.comments[0], {
    author: ADA,
    content: "Check the totals",
    created_at: "2026-12-07T09:00:00Z",
    deleted: false,
    id: "c1",
    modified_at: "2026-12-07T10:00:00Z",
    quoted: "Total: 1200",
    replies: [
      {
        action: "resolve",
        author: ADA,
        content: "Done.",
        created_at: "2026-12-07T10:00:00Z",
        deleted: false,
        id: "r1",
        modified_at: "2026-12-07T10:00:00Z",
      },
    ],
    resolved: true,
  });
  await expectCall(getComment, { file_id: "file1", id: "c1" }, COMMENT, {
    method: "GET",
    path: "/drive/v3/files/file1/comments/c1",
    query: { fields: COMMENT_FIELDS },
  });
  await expectCall(
    createComment,
    { content: "Check the totals", file_id: "file1", quoted: "Total: 1200" },
    COMMENT,
    {
      body: {
        content: "Check the totals",
        quotedFileContent: { mimeType: "text/plain", value: "Total: 1200" },
      },
      method: "POST",
      path: "/drive/v3/files/file1/comments",
      query: { fields: COMMENT_FIELDS },
    }
  );
  await expectCall(
    updateComment,
    { content: "Check the sums", file_id: "file1", id: "c1" },
    COMMENT,
    {
      body: { content: "Check the sums" },
      method: "PATCH",
      path: "/drive/v3/files/file1/comments/c1",
    }
  );
  await expectCall(deleteComment, { file_id: "file1", id: "c1" }, null, {
    method: "DELETE",
    path: "/drive/v3/files/file1/comments/c1",
  });
});

await test("replies: list, get, resolve a comment, update and delete", async () => {
  const on = { comment_id: "c1", file_id: "file1" };
  const listed = await expectCall(
    listReplies,
    on,
    { kind: "drive#replyList", replies: [REPLY] },
    {
      method: "GET",
      path: "/drive/v3/files/file1/comments/c1/replies",
      query: { fields: `nextPageToken,replies(${REPLY_FIELDS})` },
    }
  );
  assert.equal(listed.replies[0]?.action, "resolve");
  await expectCall(getReply, { ...on, id: "r1" }, REPLY, {
    method: "GET",
    path: "/drive/v3/files/file1/comments/c1/replies/r1",
  });
  await expectCall(
    createReply,
    { ...on, action: "resolve", content: "Done." },
    REPLY,
    {
      body: { action: "resolve", content: "Done." },
      method: "POST",
      path: "/drive/v3/files/file1/comments/c1/replies",
      query: { fields: REPLY_FIELDS },
    }
  );
  await expectCall(updateReply, { ...on, content: "Fixed.", id: "r1" }, REPLY, {
    body: { content: "Fixed." },
    method: "PATCH",
    path: "/drive/v3/files/file1/comments/c1/replies/r1",
  });
  await expectCall(deleteReply, { ...on, id: "r1" }, null, {
    method: "DELETE",
    path: "/drive/v3/files/file1/comments/c1/replies/r1",
  });
});

const REVISION = {
  id: "v1",
  keepForever: false,
  kind: "drive#revision",
  lastModifyingUser: USER,
  mimeType: "text/plain",
  modifiedTime: "2026-12-06T08:00:00Z",
  originalFilename: "notes.txt",
  size: "27",
};

await test("revisions: list, get, keep forever, delete", async () => {
  const listed = await expectCall(
    listRevisions,
    { file_id: "file1", limit: 500 },
    { kind: "drive#revisionList", revisions: [REVISION] },
    {
      method: "GET",
      path: "/drive/v3/files/file1/revisions",
      query: {
        fields:
          "nextPageToken,revisions(id,mimeType,modifiedTime,keepForever,published,lastModifyingUser,originalFilename,size)",
        pageSize: "500",
      },
    }
  );
  assert.deepEqual(listed.revisions[0], {
    id: "v1",
    keep_forever: false,
    mime_type: "text/plain",
    modified_at: "2026-12-06T08:00:00Z",
    modified_by: ADA,
    original_filename: "notes.txt",
    published: null,
    size: "27",
  });
  await expectCall(getRevision, { file_id: "file1", id: "v1" }, REVISION, {
    method: "GET",
    path: "/drive/v3/files/file1/revisions/v1",
  });
  const kept = await expectCall(
    updateRevision,
    { file_id: "file1", id: "v1", keep_forever: true },
    { ...REVISION, keepForever: true },
    {
      body: { keepForever: true },
      method: "PATCH",
      path: "/drive/v3/files/file1/revisions/v1",
    }
  );
  assert.equal(kept.keep_forever, true);
  await expectCall(deleteRevision, { file_id: "file1", id: "v1" }, null, {
    method: "DELETE",
    path: "/drive/v3/files/file1/revisions/v1",
  });
});

await test("a reply needs words, an action or both", async () => {
  const { run, sent } = withConnect(
    served,
    { body: {}, status: 200 },
    { service: service.service }
  );
  const result = await run(
    call(createReply, { comment_id: "c1", file_id: "file1" })
  );
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});
