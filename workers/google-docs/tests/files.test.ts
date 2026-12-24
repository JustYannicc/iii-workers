// A Google Doc as a file: each function calls the google-drive worker's function, which stands in
// here and records what it was asked. No engine, no Drive.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import {
  copyFile,
  createFile,
  createPermission,
  downloadFile,
  getFile,
  listRevisions,
  readFile,
  startApproval,
  updateFile,
  updateRevision,
} from "google-drive/contracts";
import { call, CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  copyDocument,
  documentDetails,
  exportDocument,
  listVersions,
  moveDocument,
  NotOffered,
  publishDocument,
  renameDocument,
  requestApproval,
  shareDocument,
  trashDocument,
} from "../src/contracts.ts";
import { functions } from "./fixture.ts";

// A Google Doc as google-drive::files::get answers it.
const DETAILS = {
  created_at: "2026-12-01T09:00:00Z",
  description: null,
  drive_id: null,
  editors_can_share: true,
  folder_color: null,
  id: "doc1",
  locked: false,
  mime_type: "application/vnd.google-apps.document",
  modified_at: "2026-12-08T09:00:00Z",
  name: "Garden plans",
  owned_by_me: true,
  parents: ["folderA"],
  shared: false,
  shortcut_to: null,
  size: null,
  starred: false,
  trashed: false,
  viewed_at: null,
  viewers_can_copy: true,
  web_link: "https://docs.google.com/document/d/doc1/edit",
};

const revision = (id: string, published = false) => ({
  id,
  keep_forever: null,
  mime_type: "application/vnd.google-apps.document",
  modified_at: "2026-12-08T09:00:00Z",
  modified_by: { email: "ada@example.com", me: false, name: "Ada" },
  original_filename: null,
  published,
  size: null,
});

/** Every google-drive function these call, standing in, with what each was asked. */
const drive = () => {
  const asked: { id: string; input: unknown }[] = [];
  const answer = <A>(id: string, input: unknown, value: A) => {
    asked.push({ id, input });
    return value;
  };
  const stands = serve(
    implement(getFile, (input) =>
      Effect.sync(() => answer(getFile.id, input, DETAILS))
    ),
    implement(updateFile, (input) =>
      Effect.sync(() => answer(updateFile.id, input, DETAILS))
    ),
    implement(createFile, (input) =>
      Effect.sync(() => answer(createFile.id, input, DETAILS))
    ),
    implement(copyFile, (input) =>
      Effect.sync(() =>
        answer(copyFile.id, input, { ...DETAILS, id: "doc2", web_link: null })
      )
    ),
    implement(listRevisions, (input) =>
      Effect.sync(() => {
        answer(listRevisions.id, input, undefined);
        return input.page_token === undefined
          ? { next_page_token: "p2", revisions: [revision("1")] }
          : { next_page_token: null, revisions: [revision("2", true)] };
      })
    ),
    implement(updateRevision, (input) =>
      Effect.sync(() =>
        answer(updateRevision.id, input, revision(input.id, input.published))
      )
    ),
    implement(createPermission, (input) =>
      Effect.sync(() => {
        answer(createPermission.id, input, undefined);
        return {
          allow_discovery: null,
          display_name: null,
          domain: null,
          email: input.email ?? null,
          expires_at: null,
          id: "perm1",
          pending_owner: false,
          role: input.role,
          type: input.type,
        };
      })
    ),
    implement(startApproval, (input) =>
      Effect.sync(() => {
        answer(startApproval.id, input, undefined);
        return {
          approved_revision_id: null,
          completed_at: null,
          created_at: null,
          due_at: null,
          file_id: input.file_id,
          id: "appr1",
          initiator: null,
          modified_at: null,
          reviewers: [],
          status: "IN_PROGRESS",
        };
      })
    ),
    implement(readFile, (input) =>
      Effect.sync(() => {
        answer(readFile.id, input, undefined);
        return {
          format: "markdown" as const,
          id: "doc1",
          mime_type: DETAILS.mime_type,
          name: DETAILS.name,
          next_char: null,
          text: "# Garden plans\n",
          truncated: false,
        };
      })
    ),
    implement(downloadFile, (input) =>
      Effect.sync(() => {
        answer(downloadFile.id, input, undefined);
        return {
          base64: "JVBERi0=",
          id: "doc1",
          mime_type: "application/pdf",
          name: DETAILS.name,
          size: 5,
        };
      })
    )
  );
  const { run } = withConnect(Layer.mergeAll(functions(), stands), {
    body: {},
    status: 200,
  });
  // What was asked beside the lookup every function makes first, to check the file is a Doc.
  const changes = () => asked.filter((each) => each.id !== getFile.id);
  return { asked, changes, run };
};

test("copy, rename and trash go to Drive's copy and update with the document's id", async () => {
  const { changes, run } = drive();
  const copied = await run(
    call(copyDocument, {
      document_id: "doc1",
      folder_id: "folderB",
      title: "Plans 2",
    })
  );
  assert.ok(copied._tag === "Success");
  assert.deepEqual(copied.success, { document_id: "doc2", web_link: null });
  await run(call(renameDocument, { document_id: "doc1", title: "Plans" }));
  await run(call(trashDocument, { document_id: "doc1" }));
  await run(call(trashDocument, { document_id: "doc1", restore: true }));
  assert.deepEqual(changes(), [
    {
      id: copyFile.id,
      input: { id: "doc1", name: "Plans 2", parent_id: "folderB" },
    },
    { id: updateFile.id, input: { id: "doc1", name: "Plans" } },
    { id: updateFile.id, input: { id: "doc1", trashed: true } },
    { id: updateFile.id, input: { id: "doc1", trashed: false } },
  ]);
});

test("moving takes the document out of its folders into the new one; a shortcut leaves it where it is", async () => {
  const { asked, run } = drive();
  await run(call(moveDocument, { document_id: "doc1", folder_id: "folderB" }));
  await run(
    call(moveDocument, {
      document_id: "doc1",
      folder_id: "folderC",
      shortcut: true,
    })
  );
  assert.deepEqual(asked, [
    { id: getFile.id, input: { id: "doc1" } },
    {
      id: updateFile.id,
      input: {
        add_parents: ["folderB"],
        id: "doc1",
        remove_parents: ["folderA"],
      },
    },
    { id: getFile.id, input: { id: "doc1" } },
    {
      id: createFile.id,
      input: {
        name: "Garden plans",
        parent_id: "folderC",
        target_id: "doc1",
        type: "shortcut",
      },
    },
  ]);
});

test("details and versions come from Drive in this worker's words", async () => {
  const { run } = drive();
  const details = await run(call(documentDetails, { document_id: "doc1" }));
  assert.ok(details._tag === "Success");
  assert.deepEqual(details.success, {
    created_at: "2026-12-01T09:00:00Z",
    folder_ids: ["folderA"],
    modified_at: "2026-12-08T09:00:00Z",
    owned_by_me: true,
    shared: false,
    starred: false,
    title: "Garden plans",
    trashed: false,
    web_link: "https://docs.google.com/document/d/doc1/edit",
  });
  const versions = await run(call(listVersions, { document_id: "doc1" }));
  assert.ok(versions._tag === "Success");
  assert.deepEqual(versions.success, {
    next_page_token: "p2",
    versions: [
      {
        modified_at: "2026-12-08T09:00:00Z",
        modified_by: "Ada",
        published: false,
        revision_id: "1",
      },
    ],
  });
});

test("publishing updates the latest version, read across every page of versions", async () => {
  const { asked, run } = drive();
  const result = await run(
    call(publishDocument, { document_id: "doc1", published: true })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    published: true,
    web_link: "https://docs.google.com/document/d/doc1/pub",
  });
  assert.deepEqual(asked.at(-1), {
    id: updateRevision.id,
    input: { file_id: "doc1", id: "2", publish_auto: true, published: true },
  });
  const stop = await run(
    call(publishDocument, { document_id: "doc1", published: false })
  );
  assert.ok(stop._tag === "Success");
  // Version 2 is the published one: stopping unpublishes it, not only the latest.
  assert.deepEqual(
    asked.findLast((each) => each.id === updateRevision.id),
    {
      id: updateRevision.id,
      input: { file_id: "doc1", id: "2", published: false },
    }
  );
});

test("sharing and approvals pass what Drive takes, and refuse what it would not", async () => {
  const { changes, run } = drive();
  const shared = await run(
    call(shareDocument, {
      document_id: "doc1",
      email: "bo@example.com",
      role: "commenter",
    })
  );
  assert.ok(shared._tag === "Success");
  assert.equal(shared.success.permission_id, "perm1");
  const approval = await run(
    call(requestApproval, {
      document_id: "doc1",
      reviewers: ["bo@example.com"],
    })
  );
  assert.ok(approval._tag === "Success");
  assert.equal(approval.success.approval_id, "appr1");
  assert.deepEqual(changes(), [
    {
      id: createPermission.id,
      input: {
        email: "bo@example.com",
        file_id: "doc1",
        role: "commenter",
        type: "user",
      },
    },
    {
      id: startApproval.id,
      input: { file_id: "doc1", reviewers: ["bo@example.com"] },
    },
  ]);
  const noEmail = await run(
    call(shareDocument, { document_id: "doc1", role: "reader" })
  );
  const ownerless = await run(
    call(shareDocument, {
      document_id: "doc1",
      email: "bo@example.com",
      role: "owner",
    })
  );
  const groupOwner = await run(
    call(shareDocument, {
      document_id: "doc1",
      email: "team@example.com",
      role: "owner",
      transfer_ownership: true,
      type: "group",
    })
  );
  const mailedLink = await run(
    call(shareDocument, {
      document_id: "doc1",
      notify: true,
      role: "reader",
      type: "anyone",
    })
  );
  for (const refused of [noEmail, ownerless, groupOwner, mailedLink]) {
    assert.ok(
      refused._tag === "Failure" &&
        refused.failure._tag === "CallFailed" &&
        refused.failure.code === "invalid_input"
    );
  }
  assert.equal(changes().length, 2);
});

test("export gives Markdown as text, PDF and Word as bytes, and names what Drive cannot export yet", async () => {
  const { changes, run } = drive();
  const markdown = await run(
    call(exportDocument, { document_id: "doc1", format: "md" })
  );
  assert.ok(markdown._tag === "Success");
  assert.equal(markdown.success.text, "# Garden plans\n");
  const pdf = await run(
    call(exportDocument, { document_id: "doc1", format: "pdf" })
  );
  assert.ok(pdf._tag === "Success");
  assert.deepEqual(pdf.success, {
    base64: "JVBERi0=",
    content_type: "application/pdf",
    text: null,
    truncated: false,
  });
  await run(call(exportDocument, { document_id: "doc1", format: "docx" }));
  assert.deepEqual(
    changes().map((each) => each.input),
    [
      { id: "doc1", max_chars: 100_000 },
      { as: "pdf", id: "doc1" },
      { as: "office", id: "doc1" },
    ]
  );
  const epub = await run(
    call(exportDocument, { document_id: "doc1", format: "epub" })
  );
  assert.ok(epub._tag === "Failure" && epub.failure instanceof NotOffered);
});

test("with the google-drive worker away, a file function says Drive is not answering", async () => {
  const { run } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(
    call(renameDocument, { document_id: "doc1", title: "x" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
});

test("a change Drive did not answer in time may have happened, and says so", async () => {
  const { run } = withConnect(
    Layer.mergeAll(
      functions(),
      serve(
        implement(getFile, () => Effect.succeed(DETAILS)),
        implement(updateFile, () =>
          Effect.succeed({ ...DETAILS, name: "Another" })
        )
      )
    ),
    { body: {}, status: 200 },
    {
      // The change goes through, and its answer is lost.
      intercept: ({ functionId }, proceed) =>
        functionId === updateFile.id
          ? Effect.andThen(
              proceed,
              Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId,
                  message: "no answer",
                })
              )
            )
          : proceed,
    }
  );
  const result = await run(
    call(renameDocument, { document_id: "doc1", title: "Another" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
  );
});

test("exporting a file that is not a Google Doc is refused as Docs would", async () => {
  const slides = {
    ...DETAILS,
    mime_type: "application/vnd.google-apps.presentation",
  };
  const { run } = withConnect(
    Layer.mergeAll(
      functions(),
      serve(implement(getFile, () => Effect.succeed(slides)))
    ),
    { body: {}, status: 200 }
  );
  const result = await run(
    call(exportDocument, { document_id: "slides1", format: "md" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused"
  );
});

test("a file function refuses anything that is not a Google Doc before changing it", async () => {
  const asked: string[] = [];
  const folder = {
    ...DETAILS,
    mime_type: "application/vnd.google-apps.folder",
  };
  const { run } = withConnect(
    Layer.mergeAll(
      functions(),
      serve(
        implement(getFile, () =>
          Effect.sync(() => {
            asked.push("get");
            return folder;
          })
        ),
        implement(updateFile, () =>
          Effect.sync(() => {
            asked.push("update");
            return folder;
          })
        )
      )
    ),
    { body: {}, status: 200 }
  );
  const result = await run(call(trashDocument, { document_id: "folder1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused"
  );
  assert.deepEqual(asked, ["get"]);
});
