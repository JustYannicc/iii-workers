// Texts a page may change: only where plain words keep all they hold, over what was read, and as whoever may.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { plainOf } from "../src/items/plain.ts";
import { theIssue } from "./items-issue.ts";
import type { IssueOptions } from "./items-issue.ts";
import { byId, inputOf, named, press } from "./items-press.ts";
import { ok } from "./worker.ts";

const doc = (...content: readonly Schema.Json[]) => ({
  content,
  type: "doc",
  version: 1,
});
const words = (text: string, ...marks: readonly string[]) => ({
  content: [
    {
      ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
      text,
      type: "text",
    },
  ],
  type: "paragraph",
});

const EMPTY = { content: [], type: "paragraph" };
const LINES = /^It has empty lines, or blanks at its beginning/u;

test("plain words are enough only for a text that says nothing else", () => {
  const cases: readonly {
    readonly holds: Schema.Json;
    /** What the field starts with; without it the text is not offered. */
    readonly starts?: string;
    readonly why?: RegExp;
  }[] = [
    {
      holds: doc(words("The roof"), words("leaks.")),
      starts: "The roof\n\nleaks.",
    },
    { holds: null, starts: "" },
    {
      holds: doc(words("Bold", "strong")),
      why: /^It has text styles, which would be lost/u,
    },
    {
      holds: doc(
        { content: [], type: "table" },
        { attrs: { layout: "center" }, content: [], type: "mediaSingle" }
      ),
      why: /^It has 1 picture or file and tables, which would be lost/u,
    },
    {
      holds: doc({
        content: [{ attrs: { id: "u-2", text: "@Bob" }, type: "mention" }],
        type: "paragraph",
      }),
      why: /^It has mentions, which would be lost/u,
    },
    {
      holds: doc(words("Write [~accountid:u-2] to name somebody")),
      why: /^It would not come back as it is/u,
    },
    // What nobody would miss may go: blanks at the end of a line, and empty lines at the end of it all.
    {
      holds: doc(words("The roof  "), words("leaks. "), EMPTY, EMPTY),
      starts: "The roof\n\nleaks.",
    },
    { holds: doc(words("    indented")), why: LINES },
    { holds: doc(words("\u00A0indented")), why: LINES },
    { holds: doc(EMPTY, words("The roof")), why: LINES },
    { holds: doc(words("The roof"), EMPTY, words("leaks.")), why: LINES },
    { holds: doc(words("The roof\n\nleaks.")), why: LINES },
    { holds: doc(words("x".repeat(32_001))), why: /^It is longer than/u },
  ];
  for (const { holds, starts, why } of cases) {
    const plain = plainOf("description", holds);
    if (starts === undefined) {
      assert.ok("why" in plain, JSON.stringify(holds).slice(0, 200));
      assert.match(plain.why, why ?? /./u);
    } else {
      assert.deepEqual(plain, { text: starts });
    }
  }
});

/** The change of a description that is offered for this one. */
const offered = async (description: Schema.Json) => {
  const { found } = await press(
    { fields: { description } },
    ({ needs }) => needs?.[0]?.field === "description"
  );
  return found[0];
};

test("a text is offered to be changed with what it starts from, or with what would be lost", async () => {
  const plain = await offered(doc(words("The roof")));
  assert.equal(plain?.needs?.[0]?.value, "The roof");
  assert.equal(plain.blocked?.name, "needs_approval");
  const bold = await offered(doc(words("Bold", "strong")));
  assert.equal(bold?.needs?.[0]?.value, undefined);
  // The other reason is the one that stays when a page can ask for approval.
  assert.match(bold?.blocked?.why ?? "", /^It has text styles/u);
  assert.equal(bold?.blocked?.name, undefined);
});

test("a change of a text is refused once somebody else changed the issue", async () => {
  const {
    approved,
    found,
    issue: there,
  } = await press({}, ({ needs }) => needs?.[0]?.field === "summary");
  const [edit] = found;
  assert.ok(edit);
  there.fields.updated = "2026-12-09T10:00:00.000+0100";
  const result = await approved(byId(edit.function_id), inputOf(edit));
  assert.ok(result._tag === "Failure");
  assert.match(JSON.stringify(result.failure), /ChangedSince/u);
});

test("one's own comment can be changed and deleted, another's only by whoever may", async () => {
  const own = await press(
    { may: ["EDIT_OWN_COMMENTS", "DELETE_OWN_COMMENTS"] },
    () => true,
    true
  );
  assert.deepEqual(own.found.map(named), ["edit text", "delete"]);
  assert.deepEqual(
    own.found.map(({ asks }) => asks),
    [false, true]
  );
  for (const wanted of ["edit", "delete"]) {
    // oxlint-disable-next-line no-await-in-loop -- each on a comment of its own, one after another.
    const { approved, found } = await press(
      { may: ["EDIT_OWN_COMMENTS", "DELETE_OWN_COMMENTS"] },
      ({ action }) => action === wanted,
      true
    );
    const [action] = found;
    assert.ok(action);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const result = await approved(byId(action.function_id), inputOf(action));
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
  const nobody = await press({ may: [] }, () => true, true);
  assert.deepEqual(nobody.found, []);
});

/** What is offered on one comment, as Jira gives it. */
const onComment = async (
  comment: Readonly<Record<string, Schema.Json>>,
  options: IssueOptions = {}
) => {
  const { read } = theIssue({
    ...options,
    instead: (_, rest) =>
      rest.endsWith("/comment")
        ? {
            body: {
              comments: [
                {
                  author: { accountId: "u-1", displayName: "Ada Example" },
                  body: doc(words("As agreed")),
                  created: "2026-12-08T10:00:00.000+0100",
                  id: "100",
                  ...comment,
                },
              ],
              total: 1,
            },
            status: 200,
          }
        : undefined,
  });
  const { talk } = await read();
  return talk[0]?.can ?? [];
};
const BY_BOB = { author: { accountId: "u-2", displayName: "Bob" } };

test("somebody else's comment is not offered to whoever may change their own", async () => {
  const own = ["EDIT_OWN_COMMENTS", "DELETE_OWN_COMMENTS"] as const;
  const all = ["EDIT_ALL_COMMENTS", "DELETE_ALL_COMMENTS"] as const;
  assert.deepEqual(await onComment(BY_BOB, { may: own }), []);
  const any = await onComment(BY_BOB, { may: all });
  assert.deepEqual(any.map(named), ["edit text", "delete"]);
});

test("a comment whose readers or writer nobody can name is not offered", async () => {
  // Kept to a group that Jira names only by its id.
  const [kept] = await onComment({
    visibility: { identifier: "g-1", type: "group" },
  });
  assert.equal(
    kept?.blocked?.why,
    "Jira does not say who reads it. Change it in Jira."
  );
  const [edit, remove] = await onComment({ author: { accountId: "u-1" } });
  for (const action of [edit, remove]) {
    assert.equal(
      action?.blocked?.why,
      "Jira does not say whose it is. Do it in Jira."
    );
  }
});

test("a change of a comment that the customer reads says so", async () => {
  const project = { id: "10000", key: "PROJ", projectTypeKey: "service_desk" };
  const [shown] = await onComment({ jsdPublic: true }, { project });
  assert.deepEqual(shown?.also, ["The customer reads it"]);
  const [internal] = await onComment({ jsdPublic: false }, { project });
  assert.equal(internal?.also, undefined);
});

test("on a service desk's request a comment says that the customer reads it", async () => {
  const project = { id: "10000", key: "PROJ", projectTypeKey: "service_desk" };
  const { approved, found } = await press(
    { project },
    ({ action }) => action === "comment"
  );
  const [comment] = found;
  assert.ok(comment);
  assert.deepEqual(comment.also, ["The customer reads it"]);
  ok(await approved(byId(comment.function_id), inputOf(comment)));
  // Of a kind nobody knows the readers of, its function refuses: so it is not offered.
  const strange = await press(
    { project: { ...project, projectTypeKey: "customer_service" } },
    ({ action }) => action === "comment"
  );
  assert.match(
    strange.found[0]?.blocked?.why ?? "",
    /does not say who reads it/u
  );
});
