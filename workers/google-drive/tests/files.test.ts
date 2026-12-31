// One account's files on a test worker with a stand-in for connect: what the functions ask
// connect to send, and what they make of Drive's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { AnswerTooLarge } from "connect/service";
import { asSent, withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  listFiles,
  NotText,
  readFile,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { getFileLive, listFilesLive, readFileLive } from "../src/files.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const functions = (maxChars = 100_000) =>
  serve(listFilesLive, getFileLive, readFileLive).pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: [],
        eventAttempts: 5,
        maxChars,
        pollSeconds: 60,
      })
    )
  );

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz";
const DOC = {
  id: ID,
  kind: "drive#file",
  mimeType: "application/vnd.google-apps.document",
  modifiedTime: "2026-12-01T09:00:00.000Z",
  name: "Budget",
  webViewLink: `https://docs.google.com/document/d/${ID}/edit`,
};

const META = {
  fields: "id,name,mimeType,modifiedTime,webViewLink,shortcutDetails(targetId)",
  supportsAllDrives: "true",
};

/** A text as connect hands on a file: its bytes, base64-encoded. */
const bytesOf = (text: string) => Buffer.from(text, "utf-8").toString("base64");

/** Drive as one account: metadata by id, and the content of each file, `changed` on the way or not. */
const drive =
  (
    files: Record<string, object>,
    content: Record<string, string>,
    changed: Pick<Answer, "blanked"> = {}
  ) =>
  (sent: Sent): Answer => {
    const [, id, rest] =
      /^\/drive\/v3\/files\/(?<id>[^/]+)(?<rest>\/export)?$/u.exec(sent.path) ??
      [];
    const file = id === undefined ? undefined : files[id];
    if (file === undefined || id === undefined) {
      return {
        body: { error: { code: 404, message: "File not found." } },
        status: 404,
      };
    }
    const wantsContent = rest !== undefined || sent.query?.alt === "media";
    if (!wantsContent) {
      return { body: file, status: 200 };
    }
    // Content is asked for as a file, whatever kind of text it is.
    assert.equal(sent.answer, "base64");
    return { ...changed, body: bytesOf(content[id] ?? ""), status: 200 };
  };

test("a page of files covers shared drives and is newest first", async () => {
  const { run, sent } = withConnect(
    functions(),
    {
      body: { files: [DOC], kind: "drive#fileList", nextPageToken: "n2" },
      status: 200,
    },
    { service: service.service }
  );
  const result = await run(
    call(listFiles, { limit: 5, query: "name contains 'budget'" })
  );
  assert.deepEqual(sent[0]?.query, {
    corpora: "allDrives",
    fields:
      "nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,webViewLink)",
    includeItemsFromAllDrives: "true",
    orderBy: "modifiedTime desc",
    pageSize: "5",
    q: "name contains 'budget'",
    supportsAllDrives: "true",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    files: [
      {
        id: ID,
        mime_type: "application/vnd.google-apps.document",
        modified_at: "2026-12-01T09:00:00.000Z",
        name: "Budget",
        web_link: `https://docs.google.com/document/d/${ID}/edit`,
      },
    ],
    incomplete: false,
    next_page_token: "n2",
  });
});

test("a search with a fullText term asks for no order, which Drive refuses", async () => {
  const { run, sent } = withConnect(
    functions(),
    {
      body: { files: [] },
      status: 200,
    },
    { service: service.service }
  );
  await run(call(listFiles, { query: "fullText contains 'invoice'" }));
  assert.equal(sent[0]?.query?.orderBy, undefined);
});

test("a Google Doc is read as Markdown", async () => {
  const { run, sent } = withConnect(
    functions(),
    drive({ [ID]: DOC }, { [ID]: "# Budget\n\n| Rent | 1200 |" }),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.deepEqual(
    sent.map((each) => [each.path, each.query]),
    [
      [`/drive/v3/files/${ID}`, META],
      [`/drive/v3/files/${ID}/export`, { mimeType: "text/markdown" }],
    ]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    format: "markdown",
    id: ID,
    mime_type: "application/vnd.google-apps.document",
    name: "Budget",
    next_char: null,
    text: "# Budget\n\n| Rent | 1200 |",
    truncated: false,
  });
});

test("a Docs, Sheets or Drive link is read as the file it names", async () => {
  const links = [
    `https://docs.google.com/document/d/${ID}/edit?tab=t.0`,
    `https://docs.google.com/document/u/1/d/${ID}/edit`,
    `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`,
    `https://drive.google.com/file/d/${ID}/view`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/uc?export=download&id=${ID}`,
    `https://docs.google.com/a/example.com/presentation/d/${ID}/edit`,
  ];
  await Promise.all(
    links.map(async (link) => {
      const { run, sent } = withConnect(
        functions(),
        drive({ [ID]: DOC }, { [ID]: "text" }),
        { service: service.service }
      );
      const result = await run(call(readFile, { id: link }));
      assert.ok(result._tag === "Success", link);
      assert.equal(sent[0]?.path, `/drive/v3/files/${ID}`, link);
    })
  );
});

test("a shortcut is followed to its file, and a Sheet is its first sheet as CSV", async () => {
  const SHEET = "1SheetSheetSheetSheetSheet";
  const { run, sent } = withConnect(
    functions(),
    drive(
      {
        [ID]: {
          ...DOC,
          mimeType: "application/vnd.google-apps.shortcut",
          shortcutDetails: {
            targetId: SHEET,
            targetMimeType: "application/vnd.google-apps.spreadsheet",
          },
        },
        [SHEET]: {
          ...DOC,
          id: SHEET,
          mimeType: "application/vnd.google-apps.spreadsheet",
        },
      },
      { [SHEET]: "a,b\n1,2" }
    ),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.deepEqual(
    sent.map((each) => each.path),
    [
      `/drive/v3/files/${ID}`,
      `/drive/v3/files/${SHEET}`,
      `/drive/v3/files/${SHEET}/export`,
    ]
  );
  assert.equal(sent[2]?.query?.mimeType, "text/csv");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, SHEET);
  assert.equal(result.success.format, "csv");
  assert.equal(result.success.text, "a,b\n1,2");
  // The other tabs are not in it, and whoever reads it is told.
  assert.match(result.success.left_out ?? "", /first tab.*values::get/u);
});

test("a text file is downloaded as it is, from any drive", async () => {
  const { run, sent } = withConnect(
    functions(),
    drive({ [ID]: { ...DOC, mimeType: "text/plain" } }, { [ID]: "notes" }),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.deepEqual(sent[1]?.query, { alt: "media", supportsAllDrives: "true" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [result.success.format, result.success.text],
    ["text", "notes"]
  );
});

/** What reading a JSON file that holds `text` answers. */
const jsonFile = async (text: string) => {
  const { run } = withConnect(
    functions(),
    drive({ [ID]: { ...DOC, mimeType: "application/json" } }, { [ID]: text }),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(result._tag === "Success");
  return result.success;
};

/** Why reading a document fails when its content is answered with `answer`. */
const contentAnswered = async (answer: Answer | ConnectFailure) => {
  const { run } = withConnect(
    functions(),
    (sent) => (sent.answer === "base64" ? answer : { body: DOC, status: 200 }),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(result._tag === "Failure");
  return result.failure;
};

test("a JSON file is read as Drive has it, and an empty file as no text", async () => {
  const json = '{\n  "a": 1.0,\n  "a": 12345678901234567890\n}\n';
  const [whole, empty] = await Promise.all([jsonFile(json), jsonFile("")]);
  assert.equal(whole.text, json);
  assert.equal(whole.blanked, undefined);
  assert.deepEqual(
    [empty.text, empty.next_char, empty.truncated],
    ["", null, false]
  );
});

test("a text something was changed in says so, in every part of it", async () => {
  const { run } = withConnect(
    functions(),
    drive({ [ID]: DOC }, { [ID]: "key [withheld]" }, { blanked: true }),
    { service: service.service }
  );
  const parts = await Promise.all(
    [0, 4].map(
      async (from) =>
        await run(call(readFile, { from_char: from, id: ID, max_chars: 4 }))
    )
  );
  assert.deepEqual(
    parts.map((part) =>
      part._tag === "Success"
        ? [part.success.text, part.success.blanked]
        : ["failed"]
    ),
    [
      ["key ", true],
      ["[wit", true],
    ]
  );
});

test("a text larger than connect passes on fails with AnswerTooLarge, and Drive's refusal stays one", async () => {
  const large = await contentAnswered(
    new AnswerTooLarge({ bytes: 11, most: 10, service: "google-drive" })
  );
  assert.ok(large instanceof AnswerTooLarge);
  const refused = await contentAnswered({
    body: bytesOf('{"error":{"code":403}}'),
    content_type: "application/json",
    status: 403,
  });
  assert.ok(refused instanceof ServiceRefused);
  assert.equal(refused.status, 403);
});

test("text is cut at what the caller asks for, never past the setting, and the rest follows from next_char", async () => {
  const long = `${"a".repeat(1000)}${"b".repeat(1000)}${"c".repeat(500)}`;
  const { run } = withConnect(
    functions(1000),
    drive({ [ID]: DOC }, { [ID]: long }),
    { service: service.service }
  );
  const bySetting = await run(call(readFile, { id: ID }));
  assert.ok(bySetting._tag === "Success");
  assert.equal(bySetting.success.text, "a".repeat(1000));
  assert.equal(bySetting.success.truncated, true);
  assert.equal(bySetting.success.next_char, 1000);
  const byCaller = await run(call(readFile, { id: ID, max_chars: 10 }));
  assert.ok(byCaller._tag === "Success");
  assert.equal(byCaller.success.text, "a".repeat(10));
  // Asking for more than the person's setting allows gets the setting's worth.
  const asked = await run(call(readFile, { id: ID, max_chars: 2500 }));
  assert.ok(asked._tag === "Success");
  assert.equal(asked.success.text.length, 1000);
  const second = await run(call(readFile, { from_char: 1000, id: ID }));
  assert.ok(second._tag === "Success");
  assert.equal(second.success.text, "b".repeat(1000));
  assert.equal(second.success.next_char, 2000);
  const last = await run(call(readFile, { from_char: 2000, id: ID }));
  assert.ok(last._tag === "Success");
  assert.equal(last.success.text, "c".repeat(500));
  assert.equal(last.success.truncated, false);
  assert.equal(last.success.next_char, null);
});

test("a part never splits an emoji and always moves on, even one character at a time", async () => {
  const text = "a😀b😀😀";
  const { run } = withConnect(
    functions(1000),
    drive({ [ID]: DOC }, { [ID]: text }),
    { service: service.service }
  );
  // Where each part starts, as the part before says: every one moves on by a whole character.
  const starts = [0, 1, 3, 4, 6];
  const parts = await Promise.all(
    starts.map(
      async (from) =>
        await run(call(readFile, { from_char: from, id: ID, max_chars: 1 }))
    )
  );
  assert.deepEqual(
    parts.map((part) =>
      part._tag === "Success"
        ? [part.success.text, part.success.next_char]
        : ["failed", null]
    ),
    [
      ["a", 1],
      ["😀", 3],
      ["b", 4],
      ["😀", 6],
      ["😀", null],
    ]
  );
  const two = await run(call(readFile, { id: ID, max_chars: 2 }));
  assert.ok(two._tag === "Success");
  assert.equal(two.success.text, "a");
  assert.equal(two.success.next_char, 1);
});

test("a file that is not text is refused without downloading it, with where to open it", async () => {
  const { run, sent } = withConnect(
    functions(),
    drive({ [ID]: { ...DOC, mimeType: "application/pdf" } }, {}),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotText);
  assert.equal(result.failure.mime_type, "application/pdf");
  assert.equal(result.failure.web_link, DOC.webViewLink);
  assert.match(result.failure.message, /google-drive::files::download/u);
  assert.equal(sent.length, 1);
});

test("an id that could leave the files path, or a link elsewhere, reaches nothing", async () => {
  const ids = [
    "../x",
    "a/b",
    "https://evil.example.com/document/d/1AbCdEfGhIjKlMnOpQrSt/edit",
    "https://docs.google.com/document/d/../../x/edit",
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vQ/pubhtml",
  ];
  await Promise.all(
    ids.map(async (id) => {
      const { run, sent } = withConnect(functions(), drive({}, {}), {
        service: service.service,
      });
      const result = await run(call(readFile, { id }));
      assert.equal(result._tag, "Failure", id);
      assert.equal(sent.length, 0, id);
    })
  );
});

test("the wide event says which file and how much, never its name or text", async () => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent) =>
      Effect.succeed({
        account: "work",
        ...drive({ [ID]: DOC }, { [ID]: "Rent 1200" })(asSent(sent)),
      })
    )
  );
  const layer = Layer.mergeAll(functions(), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    call(readFile, { id: ID }).pipe(Effect.provide(layer))
  );
  await Effect.runPromise(
    waitFor("the read's wide event", () =>
      events.some((each) => "file" in each)
    )
  );
  const event = events.find((each) => "file" in each);
  assert.deepEqual(event?.file, {
    chars: 9,
    file_changed: false,
    from: 0,
    id: ID,
    link: false,
    mime_type: "application/vnd.google-apps.document",
    shortcut: false,
    truncated: false,
  });
  const written = JSON.stringify(events);
  assert.doesNotMatch(written, /Budget|Rent 1200/u);
});

test("a word in quotes is not a fullText term, so the order stays", async () => {
  const { run, sent } = withConnect(
    functions(),
    {
      body: { files: [] },
      status: 200,
    },
    { service: service.service }
  );
  await run(
    call(listFiles, { query: String.raw`name contains 'fullText \'notes'` })
  );
  assert.equal(sent[0]?.query?.orderBy, "modifiedTime desc");
});

test("a folder fails with NotText that says it has no content, not that bytes are coming", async () => {
  const { run } = withConnect(
    functions(),
    drive(
      { [ID]: { ...DOC, mimeType: "application/vnd.google-apps.folder" } },
      {}
    ),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotText);
  assert.match(result.failure.message, /no content/u);
  assert.doesNotMatch(result.failure.message, /binary/u);
});

test("a shortcut whose file is gone is Drive's refusal", async () => {
  const { run } = withConnect(
    functions(),
    drive(
      {
        [ID]: {
          ...DOC,
          mimeType: "application/vnd.google-apps.shortcut",
          shortcutDetails: { targetId: "1GoneGoneGoneGoneGone" },
        },
      },
      {}
    ),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 404);
});

test("an id from Drive that could leave the path is an unexpected answer, and is not followed", async () => {
  const { run, sent } = withConnect(
    functions(),
    drive(
      {
        [ID]: {
          ...DOC,
          mimeType: "application/vnd.google-apps.shortcut",
          shortcutDetails: { targetId: ".." },
        },
      },
      {}
    ),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.equal(sent.length, 1);
});

test("an uploaded Markdown file says so, and a cut never splits a character", async () => {
  const { run } = withConnect(
    functions(),
    drive(
      { [ID]: { ...DOC, mimeType: "text/markdown" } },
      { [ID]: "ab\u{1F600}cd" }
    ),
    { service: service.service }
  );
  const result = await run(call(readFile, { id: ID, max_chars: 3 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.format, "markdown");
  assert.equal(result.success.text, "ab");
  assert.equal(result.success.truncated, true);
});
