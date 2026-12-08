// Find, word count, headers' text, and the functions for what no Google API offers yet.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  countDocument,
  findText,
  getText,
  insertText,
  NotOffered,
  PatternTooSlow,
  removeBullets,
  restoreVersion,
  SegmentNotFound,
  shareDocument,
} from "../src/contracts.ts";
import { insertGaps } from "../src/planned-editor.ts";
import { fileGaps } from "../src/planned-files.ts";
import { sharingGaps } from "../src/planned-sharing.ts";
import { toolGaps } from "../src/planned-tools.ts";
import { DOCUMENT, functions, once, textRun } from "./fixture.ts";

const google = { body: DOCUMENT, status: 200 };
const plannedIds = [
  ...insertGaps,
  ...toolGaps,
  ...fileGaps,
  ...sharingGaps,
].map((contract) => contract.id);

await test("find answers each match's range, tables included, and case matters only when asked", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(call(findText, { document_id: "doc1", find: "l" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.matches.map((each) => [each.start_index, each.end_index]),
    [
      [3, 4],
      [4, 5],
      [15, 16],
      [16, 17],
    ]
  );
  const cased = await run(
    call(findText, { document_id: "doc1", find: "HELLO", match_case: true })
  );
  assert.ok(cased._tag === "Success");
  assert.deepEqual(cased.success.matches, []);
  const pattern = await run(
    call(findText, { document_id: "doc1", find: "c.ll", regex: true })
  );
  assert.ok(pattern._tag === "Success");
  assert.deepEqual(pattern.success.matches, [
    { end_index: 17, start_index: 13, text: "cell" },
  ]);
});

await test("find refuses a pattern that is not a regular expression before asking Google", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(findText, { document_id: "doc1", find: "(", regex: true })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("count counts words and characters of the body, not images", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(call(countDocument, { document_id: "doc1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    characters: 11,
    characters_excluding_spaces: 11,
    paragraphs: 3,
    words: 3,
  });
});

await test("text goes into a header from index 0 by its segment id, and bullets come off a range", async () => {
  const header = await once(insertText, {
    document_id: "doc1",
    index: 0,
    segment_id: "kix.h1",
    text: "Draft",
  });
  assert.deepEqual(header.request, {
    insertText: { location: { index: 0, segmentId: "kix.h1" }, text: "Draft" },
  });
  const unlisted = await once(removeBullets, {
    document_id: "doc1",
    end_index: 10,
    start_index: 1,
  });
  assert.deepEqual(unlisted.request, {
    deleteParagraphBullets: { range: { endIndex: 10, startIndex: 1 } },
  });
});

await test("every capability no API offers is a function that says so and names its route, asking Google nothing", async () => {
  assert.equal(plannedIds.length, 39);
  assert.ok(plannedIds.every((id) => id.startsWith("google-docs::")));
  assert.equal(new Set(plannedIds).size, plannedIds.length);
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(restoreVersion, { document_id: "doc1", revision_id: "rev1" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.reason, /cannot restore/u);
  assert.match(result.failure.planned_route, /browser/u);
  assert.deepEqual(sent, []);
});

const withHeader = {
  body: {
    ...DOCUMENT,
    tabs: [
      {
        ...DOCUMENT.tabs[0],
        documentTab: {
          ...DOCUMENT.tabs[0]?.documentTab,
          headers: {
            "kix.h1": {
              content: [
                {
                  endIndex: 6,
                  paragraph: { elements: [textRun(0, "Draft\n")] },
                  startIndex: 0,
                },
              ],
              headerId: "kix.h1",
            },
          },
        },
      },
    ],
  },
  status: 200,
};

await test("a header's text is read and found by its segment id, from index 0", async () => {
  const { run } = withConnect(functions(), withHeader);
  const text = await run(
    call(getText, { document_id: "doc1", segment_id: "kix.h1" })
  );
  assert.ok(text._tag === "Success");
  assert.deepEqual(text.success.paragraphs, [
    { cell: null, end_index: 6, start_index: 0, style: null, text: "Draft\n" },
  ]);
  // The header's end, not the body's.
  assert.equal(text.success.end_index, 6);
  const found = await run(
    call(findText, { document_id: "doc1", find: "aft", segment_id: "kix.h1" })
  );
  assert.ok(found._tag === "Success");
  assert.deepEqual(found.success.matches, [
    { end_index: 5, start_index: 2, text: "aft" },
  ]);
  const missing = await run(
    call(getText, { document_id: "doc1", segment_id: "kix.gone" })
  );
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof SegmentNotFound
  );
});

await test("a pattern that would run for ever is stopped and named, and matched text is bounded", async () => {
  const slow = {
    body: {
      ...DOCUMENT,
      tabs: [
        {
          ...DOCUMENT.tabs[0],
          documentTab: {
            body: {
              content: [
                {
                  endIndex: 43,
                  paragraph: { elements: [textRun(1, `${"a".repeat(40)}!\n`)] },
                  startIndex: 1,
                },
              ],
            },
          },
        },
      ],
    },
    status: 200,
  };
  const { run } = withConnect(functions({ textMaxChars: 10 }), slow);
  const stuck = await run(
    call(findText, { document_id: "doc1", find: "(a+)+$", regex: true })
  );
  assert.ok(
    stuck._tag === "Failure" && stuck.failure instanceof PatternTooSlow
  );
  const bounded = await run(call(findText, { document_id: "doc1", find: "a" }));
  assert.ok(bounded._tag === "Success");
  assert.equal(bounded.success.matches.length, 10);
  assert.equal(bounded.success.cut, true);
});

await test("sharing takes only the combinations Drive's permissions take", async () => {
  const ok = await once(shareDocument, {
    document_id: "doc1",
    email: "bo@example.com",
    role: "commenter",
  });
  assert.ok(
    ok.result._tag === "Failure" && ok.result.failure instanceof NotOffered
  );
  const noEmail = await once(shareDocument, {
    document_id: "doc1",
    role: "reader",
  });
  const ownerless = await once(shareDocument, {
    document_id: "doc1",
    email: "bo@example.com",
    role: "owner",
  });
  assert.equal(noEmail.result._tag, "Failure");
  assert.equal(ownerless.result._tag, "Failure");
  assert.ok(
    !(
      noEmail.result._tag === "Failure" &&
      noEmail.result.failure instanceof NotOffered
    )
  );
  assert.ok(
    !(
      ownerless.result._tag === "Failure" &&
      ownerless.result.failure instanceof NotOffered
    )
  );
});
