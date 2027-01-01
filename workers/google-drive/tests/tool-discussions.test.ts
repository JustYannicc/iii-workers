import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply } from "connect/testing";
import type { ToolSent } from "connect/testing";
import type { Effect } from "effect";
import { Result, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker, CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  createDrive,
  createComment,
  createReply,
  getDrive,
  getComment,
  getReply,
  listDrives,
  listComments,
  listReplies,
  updateComment,
  updateReply,
  updateDrive,
} from "../src/contracts.ts";
import type { ReadFailure } from "../src/contracts.ts";
import { byTools, steps } from "./tool-world.ts";

const drive = { account: "work", id: "d1" };
const onFile = { account: "work", file_id: "f1" };
const comment = { ...onFile, id: "c1" };
const thread = { ...onFile, comment_id: "c1" };
const reply = { ...thread, id: "r1" };
const posted = "2026-12-02T11:10:00Z";
const shared = {
  id: "d1",
  hidden: false,
  restrictions: { domainUsersOnly: true, driveMembersOnly: false },
};
const discussion = {
  commentId: "c1",
  headPost: {
    postId: "c1",
    authorName: "Sam",
    content: "Hello",
    modifiedTime: posted,
  },
  replies: [{ postId: "r1", content: "Hi" }],
  status: "OPEN",
};
const answer = ({ tool }: ToolSent) => {
  switch (tool) {
    case "get_shared_drive_metadata": {
      return toolReply.answers(shared);
    }
    case "list_shared_drives": {
      return toolReply.answers({
        sharedDrives: [shared],
        nextPageToken: "later",
      });
    }
    default: {
      return toolReply.answers({
        commentThreads: [discussion],
        fileContent: "Not part of a comment",
      });
    }
  }
};
const options = { ...steps, answer };

const expectedDrive = {
  id: "d1",
  name: null,
  created_at: null,
  color: null,
  hidden: false,
  restrictions: {
    admin_managed: null,
    copy_requires_writer: null,
    domain_users_only: true,
    members_only: false,
    sharing_folders_requires_organizer: null,
  },
};
const expectedReply = {
  author: { name: null, email: null, me: null },
  id: "r1",
  action: null,
  content: "Hi",
  created_at: null,
  modified_at: null,
  deleted: null,
};
const expectedComment = {
  author: { name: "Sam", email: null, me: null },
  id: "c1",
  content: "Hello",
  created_at: null,
  modified_at: posted,
  deleted: null,
  quoted: null,
  replies: [expectedReply],
  resolved: false,
};

test("drives use Google's token, preserve false and leave unknown restrictions null", async () => {
  const stand = byTools(answer);
  const query = "name contains 'Team' or not (name = 'PDF')";
  const many = await stand.run(
    call(listDrives, { account: "work", query, page_token: "first", limit: 5 })
  );
  const one = await stand.run(call(getDrive, drive));
  assert.ok(Result.isSuccess(many) && Result.isSuccess(one));
  assert.deepEqual(many.success, {
    drives: [expectedDrive],
    next_page_token: "later",
  });
  assert.deepEqual(one.success, expectedDrive);
  assert.deepEqual(stand.sent, [
    {
      account: "work",
      tool: "list_shared_drives",
      arguments: { query, pageSize: 5, pageToken: "first" },
    },
    {
      account: "work",
      tool: "get_shared_drive_metadata",
      arguments: { sharedDriveId: "d1" },
    },
  ]);
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("comments and replies use one file read each, preserving only what Google says", async () => {
  const stand = byTools(answer);
  const many = await stand.run(call(listComments, onFile));
  const one = await stand.run(call(getComment, comment));
  const replies = await stand.run(call(listReplies, thread));
  const found = await stand.run(call(getReply, reply));
  assert.ok(Result.isSuccess(many) && Result.isSuccess(one));
  assert.ok(Result.isSuccess(replies) && Result.isSuccess(found));
  assert.deepEqual(many.success, {
    comments: [expectedComment],
    next_page_token: null,
  });
  assert.deepEqual(one.success, expectedComment);
  assert.deepEqual(replies.success, {
    replies: [expectedReply],
    next_page_token: null,
  });
  assert.deepEqual(found.success, expectedReply);
  const sent = {
    account: "work",
    tool: "read_file_content",
    arguments: { fileId: "f1", includeComments: true },
  };
  assert.deepEqual(stand.sent, [sent, sent, sent, sent]);
  assert.deepEqual(stand.asked, ["work", "work", "work", "work"]);
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("writes still require the API's author, timestamps, flags and restrictions", () => {
  assert.equal(Schema.is(createDrive.output)(expectedDrive), false);
  assert.equal(
    Schema.is(updateDrive.output)({ ...expectedDrive, before: {} }),
    false
  );
  assert.equal(Schema.is(createComment.output)(expectedComment), false);
  assert.equal(
    Schema.is(updateComment.output)({
      ...expectedComment,
      created_at: posted,
      deleted: false,
      replies: [],
    }),
    false
  );
  assert.equal(Schema.is(createReply.output)(expectedReply), false);
  assert.equal(
    Schema.is(updateReply.output)({
      ...expectedReply,
      created_at: posted,
      modified_at: posted,
      deleted: false,
    }),
    false
  );
});

test("a question at every shared drive, comment and reply read is passed on", async () => {
  assert.equal(await askedAtEveryStep(listDrives, {}, options), 1);
  assert.equal(await askedAtEveryStep(getDrive, drive, options), 1);
  assert.equal(await askedAtEveryStep(listComments, onFile, options), 1);
  assert.equal(await askedAtEveryStep(getComment, comment, options), 1);
  assert.equal(await askedAtEveryStep(listReplies, thread, options), 1);
  assert.equal(await askedAtEveryStep(getReply, reply, options), 1);
});

type Read = Effect.Effect<
  unknown,
  typeof ReadFailure.Type | CallFailed,
  IIIWorker
>;
const reads: readonly Read[] = [
  call(listDrives, {}),
  call(getDrive, drive),
  call(listComments, onFile),
  call(getComment, comment),
  call(listReplies, thread),
  call(getReply, reply),
];

test("an unreadable answer to each of the six reads fails without contacting the API", async () => {
  const stand = byTools(({ tool }) => {
    if (tool === "list_shared_drives") {
      return toolReply.answers({ sharedDrives: [{}] });
    }
    if (tool === "get_shared_drive_metadata") {
      return toolReply.answers({ id: "other" });
    }
    return toolReply.answers({
      commentThreads: [{ ...discussion, headPost: { postId: "other" } }],
    });
  });
  await Promise.all(
    reads.map(async (read) => {
      const result = await stand.run(read);
      assert.ok(
        Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer",
        String(result)
      );
    })
  );
  assert.equal(stand.sent.length, 6);
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("an absent list of replies is unknown and an explicit empty one is empty", async () => {
  const stand = byTools(() =>
    toolReply.answers({
      commentThreads: [
        { commentId: "c1" },
        { commentId: "c2", replies: [], status: "RESOLVED" },
      ],
    })
  );
  const missing = await stand.run(call(getComment, comment));
  assert.ok(Result.isSuccess(missing));
  assert.deepEqual(missing.success, {
    ...expectedComment,
    author: { email: null, me: null, name: null },
    content: null,
    modified_at: null,
    replies: null,
    resolved: null,
  });
  const failed = await stand.run(call(listReplies, thread));
  assert.ok(
    Result.isFailure(failed) && failed.failure._tag === "UnexpectedAnswer"
  );
  const empty = await stand.run(
    call(listReplies, { ...thread, comment_id: "c2" })
  );
  assert.ok(Result.isSuccess(empty));
  assert.deepEqual(empty.success, { replies: [], next_page_token: null });
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("local pages continue through threads and their replies without sending a cursor to Google", async () => {
  const stand = byTools(() =>
    toolReply.answers({
      commentThreads: [
        { ...discussion, replies: [{ postId: "r1" }, { postId: "r2" }] },
        { headPost: { postId: "c2" }, status: "RESOLVED" },
      ],
    })
  );
  const first = await stand.run(call(listComments, { ...onFile, limit: 1 }));
  const firstReply = await stand.run(
    call(listReplies, { ...thread, limit: 1 })
  );
  assert.ok(Result.isSuccess(first) && first.success.next_page_token !== null);
  assert.ok(
    Result.isSuccess(firstReply) && firstReply.success.next_page_token !== null
  );
  const last = await stand.run(
    call(listComments, { ...onFile, page_token: first.success.next_page_token })
  );
  const lastReply = await stand.run(
    call(listReplies, {
      ...thread,
      page_token: firstReply.success.next_page_token,
    })
  );
  assert.ok(Result.isSuccess(last) && Result.isSuccess(lastReply));
  assert.equal(last.success.comments[0]?.id, "c2");
  assert.equal(last.success.comments[0]?.resolved, true);
  assert.equal(lastReply.success.replies[0]?.id, "r2");
  assert.equal(last.success.next_page_token, null);
  assert.equal(lastReply.success.next_page_token, null);
  assert.ok(stand.sent.every((sent) => !("pageToken" in sent.arguments)));
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});

test("an unsupported file never appears to have no comments", async () => {
  const stand = byTools(() =>
    toolReply.answers({ commentsNotSupported: true })
  );
  const result = await stand.run(call(listComments, onFile));
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "ServiceRefused"
  );
  assert.deepEqual([...stand.toApi, ...stand.faults], []);
});
