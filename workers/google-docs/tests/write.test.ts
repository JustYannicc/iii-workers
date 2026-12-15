// Edits on a test worker with a stand-in for connect: the batchUpdate request each one sends, and
// what it makes of Google's replies. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  appendText,
  batchUpdate,
  createBullets,
  createDocument,
  createNamedRange,
  deleteContent,
  deleteNamedRange,
  insertImage,
  insertPageBreak,
  insertTable,
  insertText,
  replaceAllText,
  replaceNamedRange,
  ServiceRefused,
  updateParagraphStyle,
  updateTextStyle,
} from "../src/contracts.ts";
import { edited, functions } from "./fixture.ts";

const PATH = "/v1/documents/doc1:batchUpdate";

const Batch = Schema.Struct({
  requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});

/** The first request of each batchUpdate sent. */
const firstOf = (sent: readonly { body?: unknown }[]) =>
  sent.map((each) => Schema.decodeUnknownSync(Batch)(each.body).requests[0]);

/** The requests of the one batchUpdate sent. */
const requestsOf = (sent: readonly { body?: unknown }[]) => {
  assert.equal(sent.length, 1);
  return Schema.decodeUnknownSync(Batch)(sent[0]?.body).requests;
};

test("inserting text sends one insertText at the index, with the revision it must still be at", async () => {
  const { run, sent } = withConnect(functions(), edited());
  const result = await run(
    call(insertText, {
      account: "work",
      document_id: "doc1",
      index: 1,
      required_revision_id: "rev1",
      tab_id: "t.0",
      text: "Hi\n",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: {
        requests: [
          {
            insertText: {
              location: { index: 1, tabId: "t.0" },
              text: "Hi\n",
            },
          },
        ],
        writeControl: { requiredRevisionId: "rev1" },
      },
      method: "POST",
      path: PATH,
      service: "google-docs",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "doc1",
    revision_id: "rev2",
    suggestion_ids: [],
  });
});

test("appending goes to the end of the body, or of the tab named", async () => {
  const { run, sent } = withConnect(functions(), edited());
  await run(call(appendText, { document_id: "doc1", text: "End" }));
  await run(
    call(appendText, { document_id: "doc1", tab_id: "t.notes", text: "End" })
  );
  assert.deepEqual(
    sent.map((each) => each.body),
    [
      { requests: [{ insertText: { endOfSegmentLocation: {}, text: "End" } }] },
      {
        requests: [
          {
            insertText: {
              endOfSegmentLocation: { tabId: "t.notes" },
              text: "End",
            },
          },
        ],
      },
    ]
  );
});

test("replacing all text counts what changed, and a count Google leaves out is 0", async () => {
  const changed = withConnect(
    functions(),
    edited([{ replaceAllText: { occurrencesChanged: 3 } }])
  );
  const result = await changed.run(
    call(replaceAllText, {
      document_id: "doc1",
      find: "{{name}}",
      regex: false,
      replace_with: "Ada",
      tab_ids: ["t.0"],
    })
  );
  assert.deepEqual(requestsOf(changed.sent), [
    {
      replaceAllText: {
        containsText: {
          matchCase: false,
          searchByRegex: false,
          text: "{{name}}",
        },
        replaceText: "Ada",
        tabsCriteria: { tabIds: ["t.0"] },
      },
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.occurrences_changed, 3);
  const none = withConnect(functions(), edited([{ replaceAllText: {} }]));
  const nothing = await none.run(
    call(replaceAllText, { document_id: "doc1", find: "x", replace_with: "y" })
  );
  assert.ok(nothing._tag === "Success");
  assert.equal(nothing.success.occurrences_changed, 0);
});

test("ranges go to Google as startIndex and endIndex, and an end before the start is refused", async () => {
  const { run, sent } = withConnect(functions(), edited());
  await run(
    call(deleteContent, { document_id: "doc1", end_index: 5, start_index: 2 })
  );
  assert.deepEqual(requestsOf(sent), [
    { deleteContentRange: { range: { endIndex: 5, startIndex: 2 } } },
  ]);
  const backwards = await run(
    call(deleteContent, { document_id: "doc1", end_index: 2, start_index: 2 })
  );
  assert.equal(backwards._tag, "Failure");
  assert.equal(sent.length, 1);
});

test("styles name their own fields unless fields says which", async () => {
  const { run, sent } = withConnect(functions(), edited());
  await run(
    call(updateTextStyle, {
      document_id: "doc1",
      end_index: 6,
      start_index: 1,
      style: { bold: true, fontSize: { magnitude: 14, unit: "PT" } },
    })
  );
  await run(
    call(updateParagraphStyle, {
      document_id: "doc1",
      end_index: 6,
      fields: "namedStyleType,alignment",
      start_index: 1,
      style: { namedStyleType: "HEADING_2" },
      tab_id: "t.0",
    })
  );
  assert.deepEqual(firstOf(sent), [
    {
      updateTextStyle: {
        fields: "bold,fontSize",
        range: { endIndex: 6, startIndex: 1 },
        textStyle: { bold: true, fontSize: { magnitude: 14, unit: "PT" } },
      },
    },
    {
      updateParagraphStyle: {
        fields: "namedStyleType,alignment",
        paragraphStyle: { namedStyleType: "HEADING_2" },
        range: { endIndex: 6, startIndex: 1, tabId: "t.0" },
      },
    },
  ]);
});

test("a style with nothing in it and no fields is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), edited());
  const result = await run(
    call(updateTextStyle, {
      document_id: "doc1",
      end_index: 6,
      start_index: 1,
      style: {},
    })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("edits that address no index still carry the revision they must be at", async () => {
  const { run, sent } = withConnect(functions(), edited());
  await run(
    call(replaceAllText, {
      document_id: "doc1",
      find: "x",
      replace_with: "y",
      required_revision_id: "rev1",
    })
  );
  await run(
    call(appendText, {
      document_id: "doc1",
      required_revision_id: "rev1",
      text: "z",
    })
  );
  assert.deepEqual(
    sent.map(
      (each) =>
        Schema.decodeUnknownSync(
          Schema.Struct({
            writeControl: Schema.Struct({ requiredRevisionId: Schema.String }),
          })
        )(each.body).writeControl.requiredRevisionId
    ),
    ["rev1", "rev1"]
  );
});

test("bullets use the preset given, or plain discs", async () => {
  const { run, sent } = withConnect(functions(), edited());
  await run(
    call(createBullets, { document_id: "doc1", end_index: 10, start_index: 1 })
  );
  await run(
    call(createBullets, {
      document_id: "doc1",
      end_index: 10,
      preset: "NUMBERED_DECIMAL_NESTED",
      start_index: 1,
    })
  );
  assert.deepEqual(
    firstOf(sent).map(
      (request) =>
        Schema.decodeUnknownSync(
          Schema.Struct({
            createParagraphBullets: Schema.Struct({
              bulletPreset: Schema.String,
            }),
          })
        )(request).createParagraphBullets.bulletPreset
    ),
    ["BULLET_DISC_CIRCLE_SQUARE", "NUMBERED_DECIMAL_NESTED"]
  );
});

test("tables, images and page breaks go at the index given or the end of the body", async () => {
  const { run, sent } = withConnect(
    functions(),
    edited([{ insertInlineImage: { objectId: "kix.image2" } }])
  );
  await run(call(insertTable, { columns: 3, document_id: "doc1", rows: 2 }));
  const image = await run(
    call(insertImage, {
      document_id: "doc1",
      index: 7,
      uri: "https://example.com/plant.png",
      width_pt: 120,
    })
  );
  await run(call(insertPageBreak, { document_id: "doc1", index: 10 }));
  assert.deepEqual(firstOf(sent), [
    { insertTable: { columns: 3, endOfSegmentLocation: {}, rows: 2 } },
    {
      insertInlineImage: {
        location: { index: 7 },
        objectSize: { width: { magnitude: 120, unit: "PT" } },
        uri: "https://example.com/plant.png",
      },
    },
    { insertPageBreak: { location: { index: 10 } } },
  ]);
  assert.ok(image._tag === "Success");
  assert.equal(image.success.object_id, "kix.image2");
});

test("an image address that is not http or https is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), edited());
  const result = await run(
    call(insertImage, { document_id: "doc1", uri: "file:///etc/passwd" })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("named ranges: created with an id, deleted and replaced by name or id, never both", async () => {
  const create = withConnect(
    functions(),
    edited([{ createNamedRange: { namedRangeId: "kix.range2" } }])
  );
  const made = await create.run(
    call(createNamedRange, {
      document_id: "doc1",
      end_index: 6,
      name: "greeting",
      start_index: 1,
    })
  );
  assert.deepEqual(requestsOf(create.sent), [
    {
      createNamedRange: {
        name: "greeting",
        range: { endIndex: 6, startIndex: 1 },
      },
    },
  ]);
  assert.ok(made._tag === "Success");
  assert.equal(made.success.named_range_id, "kix.range2");

  const { run, sent } = withConnect(functions(), edited());
  await run(call(deleteNamedRange, { document_id: "doc1", name: "greeting" }));
  await run(
    call(replaceNamedRange, {
      document_id: "doc1",
      named_range_id: "kix.range1",
      tab_ids: ["t.0"],
      text: "Hi",
    })
  );
  assert.deepEqual(firstOf(sent), [
    { deleteNamedRange: { name: "greeting" } },
    {
      replaceNamedRangeContent: {
        namedRangeId: "kix.range1",
        tabsCriteria: { tabIds: ["t.0"] },
        text: "Hi",
      },
    },
  ]);
  const both = await run(
    call(deleteNamedRange, {
      document_id: "doc1",
      name: "greeting",
      named_range_id: "kix.range1",
    })
  );
  const neither = await run(
    call(replaceNamedRange, { document_id: "doc1", text: "Hi" })
  );
  assert.equal(both._tag, "Failure");
  assert.equal(neither._tag, "Failure");
  assert.equal(sent.length, 2);
});

test("batch-update passes Google's requests through and answers every reply", async () => {
  const { run, sent } = withConnect(
    functions(),
    edited([{}, { createHeader: { headerId: "kix.header2" } }])
  );
  const requests = [
    { insertText: { location: { index: 1 }, text: "x" } },
    { createHeader: { type: "DEFAULT" } },
  ];
  const result = await run(
    call(batchUpdate, { document_id: "doc1", requests })
  );
  assert.deepEqual(sent[0]?.body, { requests });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "doc1",
    replies: [{}, { createHeader: { headerId: "kix.header2" } }],
    revision_id: "rev2",
    suggestion_ids: [],
  });
  const empty = await run(
    call(batchUpdate, { document_id: "doc1", requests: [] })
  );
  assert.equal(empty._tag, "Failure");
});

test("creating a document sends only its title and answers where to open it", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { documentId: "doc9", revisionId: "rev1", title: "Notes" },
    status: 200,
  });
  const result = await run(call(createDocument, { title: "Notes" }));
  assert.deepEqual(sent, [
    {
      body: { title: "Notes" },
      method: "POST",
      path: "/v1/documents",
      service: "google-docs",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "doc9",
    revision_id: "rev1",
    title: "Notes",
    web_link: "https://docs.google.com/document/d/doc9/edit",
  });
});

test("an edit at a revision that has moved on reaches the caller as Google's refusal, by its status and code", async () => {
  const { run } = withConnect(functions(), {
    body: {
      error: {
        code: 400,
        message:
          "The required revision ID 'rev1' does not match the latest revision.",
        status: "INVALID_ARGUMENT",
      },
    },
    status: 400,
  });
  const result = await run(
    call(insertText, {
      document_id: "doc1",
      index: 1,
      required_revision_id: "rev1",
      text: "x",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "INVALID_ARGUMENT",
    status: 400,
  });
  assert.ok(!result.failure.message.includes("required revision"));
});
