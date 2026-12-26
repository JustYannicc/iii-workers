// The lines against Google's own pages: whom a call reaches and what it shows them, where the plain
// name of it would tell the person less, and "may" where the pages do not say. They are beside the
// lines.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "google-suite/asking";
import { untyped } from "google-suite/testing";
import { test } from "vitest";

import {
  describeAcceptSuggestion,
  describeAddReaction,
  describeCreateComment,
  describeRejectSuggestion,
  describeReplyComment,
  describeUpdateComment,
  replyComment,
} from "../src/contracts.ts";
import { asked, THERE } from "./approvals.ts";

const inDocument = {
  account: "work",
  document_id: "d1",
  document_title: "Garden plans",
};
const onHello = { end_index: 6, on_text: "Hello", start_index: 1 };
const thread = {
  comment_id: "c1",
  thread_author: "Ada",
  thread_text: "Is this right?",
};
const BO = "bo@example.com";
const CY = "cy@example.com";
const handed = { assigned_now: CY, assignee_email: BO };
const suggestion = {
  ...inDocument,
  suggested_by: "Ada",
  suggestion_id: "s1",
  summary: "Add: tomatoes",
};
const comment = { ...inDocument, ...onHello };
const reply = { ...inDocument, ...thread };

test("Google may email whoever a comment names, with a + or without, in a new one, a reply and an edited one", () => {
  assert.equal(
    describeCreateComment.line({ ...comment, content: `Ask +${BO} about it` }),
    'Comment "Ask +bo@example.com about it", naming "+bo@example.com" (Google may email them) on "Hello" in the Google Doc "Garden plans". People in the document may get an email. As account "work"'
  );
  for (const content of [`Ask +${BO} about it`, `Ask ${BO} about it`]) {
    for (const line of [
      describeCreateComment.line({ ...comment, content }),
      describeReplyComment.line({ ...reply, content }),
      describeUpdateComment.line({
        ...inDocument,
        comment_id: "c1",
        content,
        content_now: "Yes",
        post_id: "p2",
      }),
    ]) {
      assert.match(line, /naming "\+?bo@example\.com" \(Google may email/u);
      assert.doesNotMatch(line, /emailed to|who gets/u);
    }
  }
});

test("a comment that names nobody says nothing of it", () => {
  assert.doesNotMatch(
    describeCreateComment.line({ ...comment, content: "Check this" }),
    /naming|Google may/u
  );
});

test("somebody named who is also the assignee is said once, anybody else beside them still", () => {
  for (const content of [`Yours +${BO}`, `Yours ${BO}`]) {
    assert.doesNotMatch(
      describeCreateComment.line({ ...comment, assignee_email: BO, content }),
      /naming/u
    );
  }
  assert.match(
    describeCreateComment.line({
      ...comment,
      assignee_email: BO,
      content: `Yours +${BO} not +${CY}`,
    }),
    /naming "\+bo@example\.com", "\+cy@example\.com" .*assigned to "bo@example\.com"/u
  );
  // Another address that begins the same is another person.
  assert.match(
    describeCreateComment.line({
      ...comment,
      assignee_email: BO,
      content: `Yours +${BO}.au`,
    }),
    /naming "\+bo@example\.com\.au"/u
  );
});

test("a reply that hands a comment on always says who had it, or is refused", () => {
  assert.match(
    describeReplyComment.line({ ...reply, ...handed, content: `Now +${BO}` }),
    /, reassigned from "cy@example\.com" to "bo@example\.com", who gets an email/u
  );
  const crowded = describeReplyComment.line({
    ...reply,
    ...handed,
    content: "Yours now",
    document_title:
      "Garden plans for the year after next, second version with prices",
  });
  assert.match(
    crowded,
    /, reassigned from "cy@example\.com" to "bo@example\.com", who gets an email\. Others in it may too\. As account "work"$/u
  );
  const tooLong = describeReplyComment.line({
    ...reply,
    ...handed,
    assigned_now: `${"long".repeat(20)}@example.com`,
    content: "Yours now",
  });
  assert.match(tooLong, /^This will be refused: /u);
});

const assignedTo = (...emails: readonly string[]) => ({
  ...THERE,
  comments: [
    {
      commentId: "c1",
      headPost: {
        assigneeEmail: emails[0],
        author: { displayName: "Ada" },
        content: "Is this right?",
        postId: "p1",
      },
      replies: emails.slice(1).map((assigneeEmail, at) => ({
        assigneeEmail,
        content: "Yours",
        postId: `r${at}`,
      })),
      status: "OPEN",
    },
  ],
});

test("a comment is handed on only from whom the person read, the last it was assigned to", async () => {
  const input = { ...reply, ...handed, content: "Yours now" };
  const made = await asked(replyComment, input, {
    there: {
      document: assignedTo("ada@example.com", CY),
      replies: [{ addCommentReply: { post: { postId: "p9" } } }],
    },
  });
  assert.equal(made.failure, undefined);
  assert.equal(made.changes.length, 1);
  for (const document of [assignedTo(CY, "ada@example.com"), THERE]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other: they share the stand-in gate
    const { changes, failure } = await asked(replyComment, input, {
      there: { document },
    });
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.equal(changes.length, 0);
  }
  const { assigned_now: _, ...unsaid } = input;
  const { failure, sent } = await asked(untyped(replyComment), unsaid);
  assert.match(String(failure), /assigned_now and assignee_email go together/u);
  assert.equal(sent.length, 0);
});

test("accepting a suggestion shows the change to viewers and maybe on a published copy, rejecting shows nothing", () => {
  const shown =
    /; viewers then see the change, and a published copy may too\./u;
  assert.match(describeAcceptSuggestion.line(suggestion), shown);
  assert.doesNotMatch(
    describeRejectSuggestion.line(suggestion),
    /viewers|published/u
  );
});

test("a reaction says that others may see it, on a comment and on the text", () => {
  const reaction = {
    document_id: "d1",
    document_title: "Garden plans",
    emoji: "👍",
  };
  for (const on of [{ comment_id: "c1" }, { end_index: 6, start_index: 1 }]) {
    assert.match(
      describeAddReaction.line({ ...reaction, ...on }),
      /: others in the document may see that\./u
    );
  }
});
