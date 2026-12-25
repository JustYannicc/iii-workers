// Changing a comment's text leaves who sees it as it is, and the call names who that is.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { BY_HAND } from "../src/by-hand.ts";
import {
  CommentNotChanged,
  createComment,
  listComments,
  ServiceRefused,
  UnexpectedAnswer,
  updateComment,
} from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { unread as unreadFailure } from "../src/unread.ts";
import { ok, worker } from "./worker.ts";

const EVERYONE = "everyone who sees the issue";
const ADMINS = {
  identifier: "Administrators",
  type: "role",
  value: "Administrators",
};

/** A worker whose PROJ-1 has one comment, with what Jira says about who sees it. */
const commented = async (
  seen: { readonly jsdPublic?: boolean; readonly visibility?: Schema.Json } = {}
) => {
  const made = worker();
  const { id } = ok(
    await made.approved(createComment, {
      key: "PROJ-1",
      names: { issue: "Fix the roof", seenBy: EVERYONE },
      text: "Before",
    })
  );
  const comment = made.jira.issues.get("PROJ-1")?.comments[0];
  assert.ok(comment);
  Object.assign(comment, seen);
  made.sent.length = 0;
  const change = async (seenBy = EVERYONE) =>
    await made.approved(updateComment, {
      id,
      key: "PROJ-1",
      names: {
        author: "Ada Example",
        issue: "Fix the roof",
        seenBy,
        text: "Before",
      },
      text: "After",
    });
  return { ...made, change, comment };
};

type Commented = Awaited<ReturnType<typeof commented>>;

/** The call failed, and Jira was asked to change nothing. */
const refusedBy = (
  { comment, sent }: Commented,
  result: Awaited<ReturnType<Commented["change"]>>
) => {
  assert.ok(result._tag === "Failure");
  assert.ok(sent.every(({ method }) => method === "GET"));
  assert.deepEqual(comment.body, textToAdf("Before"));
  return result.failure;
};

test("a restricted comment keeps its restriction when its text changes", async () => {
  const made = await commented({ visibility: ADMINS });
  const changed = ok(await made.change("the role Administrators"));
  assert.equal(changed.text, "After");
  assert.equal(changed.visible_to, "role Administrators");
  assert.deepEqual(made.comment.visibility, ADMINS);
  assert.deepEqual(made.comment.body, textToAdf("After"));

  // Whoever says that everybody sees it is told otherwise, and nothing changes.
  const other = await commented({ visibility: ADMINS });
  const failure = refusedBy(other, await other.change());
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.seenBy");
});

test("an internal note is sent back as one, and any other comment without a mark", async () => {
  const note = await commented({ jsdPublic: false });
  ok(await note.change());
  assert.deepEqual(note.sent.at(-1)?.body, {
    body: textToAdf("After"),
    properties: [{ key: "sd.public.comment", value: { internal: true } }],
  });
  const plain = await commented();
  const changed = ok(await plain.change());
  assert.equal("visible_to" in changed, false);
  assert.deepEqual(plain.sent.at(-1)?.body, { body: textToAdf("After") });
});

/** The comment, open to everyone once Jira has answered it `times` times. */
const openedAfter = (made: Commented, times: number) => {
  let answered = 0;
  Object.defineProperty(made.comment, "visibility", {
    enumerable: true,
    get: () => {
      answered += 1;
      return answered > times ? null : ADMINS;
    },
    set: () => {
      // What is written is read from what was sent.
    },
  });
};
const readsOf = ({ sent }: Commented) =>
  sent.filter(
    ({ method, path }) => method === "GET" && /\/comment\//u.test(path)
  );

test("a comment opened between two reads is not changed, or goes out as the person approved", async () => {
  const plain = await commented({ visibility: ADMINS });
  ok(await plain.change("the role Administrators"));
  const reads = readsOf(plain).length;
  assert.ok(reads > 1);

  const between = await commented({ visibility: ADMINS });
  openedAfter(between, 1);
  const failure = refusedBy(
    between,
    await between.change("the role Administrators")
  );
  assert.ok(failure instanceof NotWhatWasApproved);

  for (let times = 2; times < reads; times += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const made = await commented({ visibility: ADMINS });
    openedAfter(made, times);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await made.change("the role Administrators");
    for (const { body } of made.sent.filter(({ method }) => method === "PUT")) {
      assert.deepEqual(body, { body: textToAdf("After"), visibility: ADMINS });
    }
  }
});

test("a restriction taken off for the first read alone does not get lost", async () => {
  const made = await commented({ visibility: ADMINS });
  let answered = 0;
  Object.defineProperty(made.comment, "visibility", {
    enumerable: true,
    get: () => {
      answered += 1;
      return answered === 1 ? null : ADMINS;
    },
  });
  const failure = refusedBy(made, await made.change("the role Administrators"));
  assert.ok(failure instanceof CommentNotChanged);
  assert.match(failure.message, /^Somebody changed the comment/u);
});

test("nothing is written when the comment or who sees it can't be read, and the failure says so", async () => {
  const unnamed = await commented({ visibility: { type: "role" } });
  const unsaid = refusedBy(unnamed, await unnamed.change("the role A"));
  assert.ok(unsaid instanceof NotWhatWasApproved);
  assert.equal(unsaid.reason, "unreadable");

  const odd = await commented();
  Object.assign(odd.comment, { jsdPublic: "false" });
  const unread = refusedBy(odd, await odd.change());
  assert.ok(unread instanceof NotWhatWasApproved);
  assert.equal(unread.reason, "unreadable");

  // A failure that says the request may have taken effect is untrue of a look.
  const noJson = unreadFailure(
    "comment",
    (reason) => new CommentNotChanged({ reason })
  )(new UnexpectedAnswer({ reason: "no JSON", service: "Jira" }));
  assert.ok(noJson instanceof CommentNotChanged);
  assert.match(noJson.message, /could not be read first.*not changed/u);

  const gone = await commented();
  gone.jira.issues.get("PROJ-1")?.comments.pop();
  const missing = refusedBy(gone, await gone.change());
  assert.ok(missing instanceof ServiceRefused);
  assert.equal(missing.status, 404);
  assert.match(missing.message, /could not be read first.*not changed/u);
});

test("a visible_to is refused with where that is said", () => {
  assert.match(
    BY_HAND["comments::update"].asked.shown({
      id: "100",
      key: "PROJ-1",
      text: "After",
      visible_to: "role Administrators",
    }),
    /will be refused: "visible_to" is not taken.*names\.seenBy/u
  );
});

test("the list says who alone sees a comment, and nothing of one everybody sees", async () => {
  const { comment, jira, run } = await commented({
    visibility: { identifier: "g-1", type: "group", value: "jira-users" },
  });
  const comments = jira.issues.get("PROJ-1")?.comments;
  comments?.push(
    { ...comment, id: "201", visibility: { identifier: "g-2", type: "group" } },
    { ...comment, id: "202", visibility: null },
    { ...comment, id: "203", visibility: {} }
  );
  const listed = ok(await run(call(listComments, { key: "PROJ-1" })));
  assert.deepEqual(
    listed.comments.map(({ visible_to }) => visible_to).toReversed(),
    [
      "group jira-users",
      "group g-2",
      undefined,
      "a role or group that Jira's answer does not name",
    ]
  );
});
