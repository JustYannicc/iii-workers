// Changing a comment's text leaves who sees it as it is, and the call names who that is.
import assert from "node:assert/strict";

import { given } from "connect/service";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  CommentNotChanged,
  createComment,
  listComments,
  ServiceRefused,
  updateComment,
} from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { ok, worker } from "./worker.ts";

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
    await made.run(call(createComment, { key: "PROJ-1", text: "Before" }))
  );
  const comment = made.jira.issues.get("PROJ-1")?.comments[0];
  assert.ok(comment);
  Object.assign(comment, seen);
  const change = async (visible_to?: string) =>
    await made.run(
      call(updateComment, {
        id,
        key: "PROJ-1",
        text: "After",
        ...given({ visible_to }),
      })
    );
  return { ...made, change, comment };
};

type Commented = Awaited<ReturnType<typeof commented>>;

/** The call failed, and Jira was asked to change nothing. */
const refusedBy = (
  { comment, sent }: Commented,
  result: Awaited<ReturnType<Commented["change"]>>
) => {
  assert.ok(result._tag === "Failure");
  assert.ok(sent.every(({ method }) => method !== "PUT"));
  assert.deepEqual(comment.body, textToAdf("Before"));
  return result.failure;
};

test("a restricted comment keeps its restriction when its text changes", async () => {
  const made = await commented({ visibility: ADMINS });
  const changed = ok(await made.change("role Administrators"));
  assert.equal(changed.text, "After");
  assert.equal(changed.visible_to, "role Administrators");
  assert.deepEqual(made.comment.visibility, ADMINS);
  assert.deepEqual(made.comment.body, textToAdf("After"));
});

test("an internal note is sent back as one", async () => {
  const made = await commented({ jsdPublic: false });
  ok(await made.change());
  assert.deepEqual(made.sent.at(-1)?.body, {
    body: textToAdf("After"),
    properties: [{ key: "sd.public.comment", value: { internal: true } }],
  });
});

test("a restricted comment is not changed by a call that names nobody, or somebody else", async () => {
  const unnamed = await commented({ visibility: ADMINS });
  const failure = refusedBy(unnamed, await unnamed.change());
  assert.ok(failure instanceof CommentNotChanged);
  assert.equal(failure.visible_to, "role Administrators");
  assert.match(
    failure.message,
    /Only the role Administrators can see.*visible_to: "role Administrators"/u
  );
  // Calling again with what the refusal names goes through.
  ok(await unnamed.change(failure.visible_to));

  const wrong = await commented({ visibility: ADMINS });
  const other = refusedBy(wrong, await wrong.change("group Administrators"));
  assert.ok(other instanceof CommentNotChanged);
  assert.match(other.message, /the call says group Administrators/u);
});

test("a comment everybody sees is changed as ever, and visible_to does not restrict it", async () => {
  const made = await commented();
  const result = await made.change("role Administrators");
  const failure = refusedBy(made, result);
  assert.ok(failure instanceof CommentNotChanged);
  assert.match(failure.message, /does not change who sees a comment/u);

  const changed = ok(await made.change());
  assert.equal("visible_to" in changed, false);
  assert.deepEqual(made.sent.at(-1)?.body, { body: textToAdf("After") });
});

test("nothing is written when the comment or its restriction can't be read", async () => {
  const unclear = [{}, { type: "role" }, { type: "team", value: "A" }, "?"];
  await Promise.all(
    unclear.map(async (visibility) => {
      const made = await commented({ visibility });
      const failure = refusedBy(made, await made.change("role Administrators"));
      assert.ok(failure instanceof CommentNotChanged);
      assert.match(failure.message, /does not say which.*not changed/u);
    })
  );

  const unsaid = await commented();
  Object.assign(unsaid.comment, { jsdPublic: "false" });
  const unknown = refusedBy(unsaid, await unsaid.change());
  assert.ok(unknown instanceof CommentNotChanged);
  assert.match(unknown.message, /whether the comment is an internal note/u);

  // Jira finds the comment by its id and then answers with one that is no text.
  const odd = await commented();
  const { id } = odd.comment;
  let reads = 0;
  Object.defineProperty(odd.comment, "id", {
    enumerable: true,
    get: () => {
      reads += 1;
      return reads === 1 ? id : 1;
    },
  });
  const unreadable = refusedBy(odd, await odd.change());
  assert.ok(unreadable instanceof CommentNotChanged);
  assert.match(unreadable.message, /could not be read first/u);

  const gone = await commented();
  gone.jira.issues.get("PROJ-1")?.comments.pop();
  const missing = refusedBy(gone, await gone.change());
  assert.ok(missing instanceof ServiceRefused);
  assert.equal(missing.status, 404);
  assert.match(missing.message, /could not be read first.*not changed/u);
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
