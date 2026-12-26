// A form as a file in Drive: each function checks the file is a Google Form, then calls the
// google-drive worker's function, which stands in here and records what it was asked.
import assert from "node:assert/strict";

import { ServiceRefused } from "connect/service";
import { withConnect } from "connect/testing";
import { copyFile, updateFile } from "google-drive/contracts";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  AsksFirst,
  copyForm,
  CopyMayBePublished,
  NeedsAnotherRoute,
  renameForm,
  shareForm,
  trashAny,
  trashForm,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { allowed, runs } from "./approvals.ts";

const draft = (account: string) => ({ account, id: `${account}-draft` });
const party = (account: string) => ({ account, id: `${account}-party` });

test("a copy goes to Drive's copy, and one that takes answers is unpublished", async () => {
  const quiet = await runs(
    copyForm,
    { ...draft("p1"), folder_id: "folderB", name: "Party 2027" },
    { copy: "p1-draft" }
  );
  assert.deepEqual(quiet.success, {
    edit_link: "https://docs.google.com/forms/d/p1-draft/edit",
    id: "p1-draft",
  });
  assert.deepEqual(quiet.drove, [
    {
      id: copyFile.id,
      input: {
        account: "p1",
        id: "p1-draft",
        name: "Party 2027",
        parent_id: "folderB",
      },
    },
  ]);
  assert.deepEqual(quiet.changes, []);
  const closed = await runs(copyForm, party("p1"), { copy: "p1-party" });
  assert.equal(closed.success?.id, "p1-party");
  assert.deepEqual(
    closed.changes.map(({ body }) => body),
    [
      {
        publishSettings: {
          publishState: { isAcceptingResponses: false, isPublished: false },
        },
        updateMask: "publishState",
      },
    ]
  );
});

test("a copy that may take answers is said to exist, by its id", async () => {
  // Google does not have the copy, or has it as a legacy form.
  await Promise.all(
    ["nowhere", "p2-legacy"].map(async (copy) => {
      const { drove, failure } = await runs(copyForm, party("p2"), { copy });
      assert.ok(failure instanceof CopyMayBePublished);
      assert.equal(failure.id, copy);
      assert.match(failure.message, /copy exists now/u);
      assert.equal(drove.length, 1);
    })
  );
});

const COPY = { formId: "form2", info: {} };
const PUBLISHED = { publishState: { isPublished: true } };

test("a copy Google does not say it unpublished may take answers", async () => {
  const { failure } = await runs(copyForm, party("p2"), {
    answer: ({ method }) => ({
      body: method === "GET" ? { ...COPY, publishSettings: PUBLISHED } : COPY,
      status: 200,
    }),
  });
  assert.ok(failure instanceof CopyMayBePublished);
  assert.equal(failure.id, "form2");
});

test("a legacy form is not copied, since its copy could not be closed", async () => {
  const { drove, failure } = await runs(copyForm, {
    account: "p3",
    id: "p3-legacy",
  });
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.function_id, "google-drive::files::copy-any");
  assert.deepEqual(drove, []);
});

test("a rename hands the old name back", async () => {
  const { drove, success } = await runs(renameForm, {
    ...party("p4"),
    name: "Party",
  });
  assert.deepEqual(success, {
    before: { name: "Summer party" },
    id: "p4-party",
    name: "Party",
  });
  assert.deepEqual(drove, [
    {
      id: updateFile.id,
      input: { account: "p4", id: "p4-party", name: "Party" },
    },
  ]);
});

/** A form without a title, published or not. */
const untitled = (publishState: { readonly isPublished?: true }) => () => ({
  body: { formId: "u1", info: {}, publishSettings: { publishState } },
  status: 200,
});

test("a published form without a title is not renamed; a draft without one is", async () => {
  const input = { account: "work", id: "u1", name: "Party" };
  const refused = await runs(renameForm, input, {
    answer: untitled({ isPublished: true }),
  });
  assert.ok(refused.failure instanceof AsksFirst);
  assert.equal(refused.failure.reason, "untitled");
  assert.deepEqual(refused.drove, []);
  const done = await runs(renameForm, input, { answer: untitled({}) });
  assert.equal(done.success?.name, "Party");
});

test("the person's own draft goes to the bin and back; one others have asks before the bin", async () => {
  const back = { ...draft("p5"), restore: true };
  const mine = [
    await runs(trashForm, draft("p5")),
    await runs(trashForm, back),
    await runs(trashForm, back, { file: { shared: true } }),
  ].map(({ drove, success }) => [success, drove[0]?.input]);
  const out = [
    { id: "p5-draft", trashed: false },
    { ...draft("p5"), trashed: false },
  ];
  assert.deepEqual(mine, [
    [
      { id: "p5-draft", trashed: true },
      { ...draft("p5"), trashed: true },
    ],
    out,
    out,
  ]);
  const { drove, failure } = await runs(trashForm, draft("p5"), {
    file: { shared: true },
  });
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.reason, "shared");
  assert.equal(failure.function_id, trashAny.id);
  assert.deepEqual(drove, []);
});

test("a form that is published, legacy, unreadable or not the person's own is not binned", async () => {
  const cases = [
    ["p6-party", {}, "published"],
    ["p6-legacy", {}, "published"],
    ["p6-nowhere", {}, "published"],
    ["p6-draft", { owned_by_me: false }, "not_own"],
  ] as const;
  await Promise.all(
    cases.flatMap(([id, file, reason]) =>
      [false, true].map(async (restore) => {
        const { drove, failure } = await runs(
          trashForm,
          { account: "p6", id, restore },
          { file }
        );
        assert.ok(failure instanceof AsksFirst, id);
        assert.equal(failure.reason, reason);
        assert.equal(failure.function_id, trashAny.id);
        assert.deepEqual(drove, []);
      })
    )
  );
});

for (const [id, published_now] of [
  ["p7-party", true],
  ["p7-legacy", true],
  ["p7-nowhere", null],
  ["p7-draft", false],
] as const) {
  test(`${id} goes to the bin once the person approved it`, async () => {
    const on = { account: "p7", id };
    const { drove, success } = await allowed(trashAny, {
      ...on,
      name_now: "Summer party",
      published_now,
    });
    assert.deepEqual(success, { id, trashed: true });
    assert.deepEqual(
      drove.map((each) => each.input),
      [{ ...on, trashed: true }]
    );
  });
}

test("what google-drive refuses once the person approved it comes back as it said it", async () => {
  const refused = new ServiceRefused({
    reason:
      "the account may not take the file out of the bin again: use google-drive::files::update-any, which needs the person's approval",
    service: "Google Drive",
    status: 403,
  });
  const { changes, drove, failure, success } = await allowed(
    trashAny,
    {
      account: "p8",
      id: "p8-party",
      name_now: "Summer party",
      published_now: true,
    },
    { refuses: refused }
  );
  assert.deepEqual(failure, refused);
  assert.equal(success, undefined);
  // It was asked once, and nothing else was tried.
  assert.deepEqual(
    drove.map(({ id }) => id),
    [updateFile.id]
  );
  assert.deepEqual(changes, []);
});

test("sharing is left to google-drive's function, which asks the person, and nothing is sent", async () => {
  const inputs = [
    { email: "ada@example.com", id: "form1", role: "editor", type: "user" },
    { id: "form1", role: "responder", type: "anyone" },
  ] as const;
  await Promise.all(
    inputs.map(async (input) => {
      const { changes, drove, failure } = await runs(shareForm, input);
      assert.ok(failure instanceof NeedsAnotherRoute);
      assert.match(failure.route, /^google-drive::permissions::create/u);
      assert.deepEqual(drove, []);
      assert.deepEqual(changes, []);
    })
  );
});

test("a file that is not a Google Form is refused before anything changes", async () => {
  const { drove, failure } = await runs(
    renameForm,
    { id: "doc1", name: "x" },
    { file: { mime_type: "application/vnd.google-apps.document" } }
  );
  assert.ok(failure instanceof ServiceRefused);
  assert.match(failure.message, /not a Google Form/u);
  assert.deepEqual(drove, []);
});

test("google-drive not running is ServiceUnavailable, not a crash", async () => {
  const { run } = withConnect(functions, { body: {}, status: 500 });
  const result = await run(call(trashForm, { id: "form1" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceUnavailable");
});
