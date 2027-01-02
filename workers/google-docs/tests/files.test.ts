// A Google Doc as a file: each function calls the google-drive worker's function, which stands in
// here and records what it was asked. No engine, no Drive.
import assert from "node:assert/strict";

import { given } from "connect/service";
import { withConnect } from "connect/testing";
import { QuestionOpen } from "connect/tool-contract";
import { Effect, Layer } from "effect";
import {
  copyFile,
  createFile,
  downloadFile,
  getFile,
  listRevisions,
  readFile,
  updateFile,
} from "google-drive/contracts";
import { call, CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  copyDocument,
  documentDetails,
  createDocument,
  exportDocument,
  listVersions,
  moveDocument,
  NotOffered,
  renameDocument,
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

/** What google-drive::files::update answers beside the file. */
const CHANGED = { before: {}, restorable_until: null };

/** Every google-drive function these call, standing in, with what each was asked. */
type Exported = typeof exportDocument.output.Type;

const drive = ({
  blanked,
  most = Number.POSITIVE_INFINITY,
  plain = false,
  text = "# Garden plans\n",
}: {
  readonly blanked?: true;
  /** The most characters Drive reads in one go. */
  readonly most?: number;
  readonly plain?: boolean;
  readonly text?: string;
} = {}) => {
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
      Effect.sync(() =>
        answer(updateFile.id, input, {
          ...DETAILS,
          ...CHANGED,
          restorable_until:
            input.trashed === true ? "2027-01-23T09:00:00.000Z" : null,
        })
      )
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
          : {
              next_page_token: null,
              revisions: [
                revision("2", true),
                { ...revision("3"), published: null },
              ],
            };
      })
    ),
    implement(readFile, (input) =>
      Effect.sync((): typeof readFile.output.Type => {
        answer(readFile.id, input, undefined);
        const from = input.from_char ?? 0;
        const end = Math.min(from + most, text.length);
        const isCut = end < text.length;
        return {
          ...given({ blanked }),
          ...(plain
            ? { format: "text", left_out: "Some text may be missing." }
            : { format: "markdown" }),
          id: "doc1",
          mime_type: DETAILS.mime_type,
          name: DETAILS.name,
          next_char: isCut ? end : null,
          text: text.slice(from, end),
          truncated: isCut,
        };
      })
    ),
    implement(downloadFile, (input) =>
      Effect.sync(() => {
        answer(downloadFile.id, input, undefined);
        return {
          ...given({ blanked }),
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
  const trashed = await run(call(trashDocument, { document_id: "doc1" }));
  assert.ok(trashed._tag === "Success");
  assert.equal(trashed.success.restorable_until, "2027-01-23T09:00:00.000Z");
  await run(call(trashDocument, { document_id: "doc1", restore: true }));
  assert.deepEqual(changes(), [
    {
      id: copyFile.id,
      input: {
        account: "work",
        id: "doc1",
        name: "Plans 2",
        parent_id: "folderB",
      },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "doc1", name: "Plans" },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "doc1", trashed: true },
    },
    {
      id: updateFile.id,
      input: { account: "work", id: "doc1", trashed: false },
    },
  ]);
});

test("moving takes the document out of its folders into the new one; a shortcut leaves it where it is", async () => {
  const { asked, run } = drive();
  const moved = await run(
    call(moveDocument, { document_id: "doc1", folder_id: "folderB" })
  );
  assert.ok(moved._tag === "Success");
  assert.deepEqual(moved.success.before, { folder_ids: ["folderA"] });
  await run(
    call(moveDocument, {
      document_id: "doc1",
      folder_id: "folderC",
      shortcut: true,
    })
  );
  assert.deepEqual(asked, [
    { id: getFile.id, input: { account: "work", id: "doc1" } },
    {
      id: updateFile.id,
      input: { account: "work", add_parents: ["folderB"], id: "doc1" },
    },
    { id: getFile.id, input: { account: "work", id: "doc1" } },
    {
      id: createFile.id,
      input: {
        account: "work",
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

test("sharing refuses what Drive would not take", async () => {
  const { asked, run } = drive();
  const share = { document_id: "doc1", email: "bo@example.com" };
  for (const input of [
    { document_id: "doc1", role: "reader" },
    { ...share, role: "owner" },
    { ...share, role: "owner", transfer_ownership: true, type: "group" },
    { document_id: "doc1", notify: true, role: "reader", type: "anyone" },
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in, in order.
    const refused = await run(call(shareDocument, input));
    assert.ok(
      refused._tag === "Failure" &&
        refused.failure._tag === "CallFailed" &&
        refused.failure.code === "invalid_input"
    );
  }
  assert.deepEqual(asked, []);
});

test.each([
  ["cut by what its letters take", { text: "\u6F22".repeat(60_000) }],
  ["cut by Drive", { most: 10_000, text: "abcde".repeat(5000) }],
])(
  "a long export %s comes in parts that make up the whole",
  async (_, file) => {
    const { text } = file;
    const { run } = drive(file);
    const parts: string[] = [];
    const partFrom = async (from_char: number): Promise<Exported> => {
      const part = await run(
        call(exportDocument, { document_id: "doc1", format: "md", from_char })
      );
      assert.ok(part._tag === "Success");
      return part.success;
    };
    for (let from: number | null = 0; from !== null;) {
      // oxlint-disable-next-line no-await-in-loop -- each part says where the next one starts.
      const part: Exported = await partFrom(from);
      assert.equal(part.truncated, part.next_char !== null);
      assert.ok(Buffer.byteLength(part.text ?? "") <= 80_000);
      parts.push(part.text ?? "");
      from = part.next_char;
    }
    assert.ok(parts.length > 1);
    assert.equal(parts.join(""), text);
  }
);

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
    next_char: null,
    text: null,
    truncated: false,
  });
  await run(call(exportDocument, { document_id: "doc1", format: "docx" }));
  // A long one is read on from where the part before ended.
  await run(
    call(exportDocument, { document_id: "doc1", format: "md", from_char: 9 })
  );
  assert.deepEqual(
    changes().map((each) => each.input),
    [
      { account: "work", id: "doc1", max_chars: 100_000 },
      { account: "work", as: "pdf", id: "doc1" },
      { account: "work", as: "office", id: "doc1" },
      { account: "work", from_char: 9, id: "doc1", max_chars: 100_000 },
    ]
  );
  const epub = await run(
    call(exportDocument, { document_id: "doc1", format: "epub" })
  );
  assert.ok(epub._tag === "Failure" && epub.failure instanceof NotOffered);
});

test("an export in which something was changed on the way is handed on saying so", async () => {
  for (const blanked of [true, undefined] as const) {
    for (const format of ["pdf", "docx", "md"] as const) {
      const { run } = drive(given({ blanked }));
      // oxlint-disable-next-line no-await-in-loop -- one Drive at a time
      const result = await run(
        call(exportDocument, { document_id: "doc1", format })
      );
      assert.ok(result._tag === "Success", String(result));
      assert.equal(result.success.blanked, blanked);
    }
  }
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
          Effect.succeed({ ...DETAILS, ...CHANGED, name: "Another" })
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
            return { ...folder, ...CHANGED };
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

test("Drive questions reach reads unchanged and writes stop before a request", async () => {
  const question = new QuestionOpen({
    number: "q_0123456789abcdef0123456789abcdef",
    service: "Google Drive",
  });
  const asked: string[] = [];
  const stands = serve(
    implement(getFile, () => {
      asked.push(getFile.id);
      return Effect.fail(question);
    }),
    implement(createFile, () => {
      asked.push(createFile.id);
      return Effect.succeed(DETAILS);
    })
  );
  const { run, sent } = withConnect(
    Layer.mergeAll(functions(), stands),
    { body: {}, status: 500 },
    { account: { agents_use: "tools" } }
  );
  const file = { account: "work", document_id: DETAILS.id };
  const changed = await run(call(renameDocument, { ...file, title: "Notes" }));
  const created = await run(call(createDocument, { title: "Notes" }));
  for (const result of [changed, created]) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "ServiceRefused"
    );
    assert.match(result.failure.message, /Google's tools/u);
  }
  assert.deepEqual(asked, []);
  const exported = await run(call(exportDocument, { ...file, format: "md" }));
  assert.ok(exported._tag === "Failure");
  assert.deepEqual(exported.failure, question);
  assert.deepEqual(asked, [getFile.id]);
  const details = await run(call(documentDetails, file));
  const versions = await run(call(listVersions, file));
  for (const result of [details, versions]) {
    assert.ok(result._tag === "Failure");
    assert.deepEqual(result.failure, question);
  }
  assert.deepEqual(sent, []);
});

test("a version with unknown publication stays unknown and plain text carries its warning", async () => {
  const { run } = drive({ plain: true });
  const versions = await run(
    call(listVersions, { document_id: DETAILS.id, page_token: "p2" })
  );
  assert.ok(versions._tag === "Success");
  assert.deepEqual(
    versions.success.versions.map((each) => each.published),
    [true, null]
  );
  const result = await run(
    call(exportDocument, { document_id: DETAILS.id, format: "md" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.content_type, "text/plain");
  assert.equal(result.success.left_out, "Some text may be missing.");
});

test("if Drive switches to tools during a write, a question cannot resume the write", async () => {
  const asked: string[] = [];
  const stands = serve(
    implement(getFile, () => {
      asked.push(getFile.id);
      return Effect.fail(
        new QuestionOpen({
          number: "q_0123456789abcdef0123456789abcdef",
          service: "Google Drive",
        })
      );
    }),
    implement(updateFile, () => {
      asked.push(updateFile.id);
      return Effect.succeed({ ...DETAILS, ...CHANGED });
    })
  );
  const { run, sent } = withConnect(Layer.mergeAll(functions(), stands), {
    body: {},
    status: 500,
  });
  const result = await run(
    call(renameDocument, { document_id: DETAILS.id, title: "New" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused"
  );
  assert.deepEqual(asked, [getFile.id]);
  assert.deepEqual(sent, []);
});
