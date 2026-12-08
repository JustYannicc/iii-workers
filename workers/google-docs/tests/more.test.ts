// Find, word count, headers' text, and the functions for what no Google API offers yet.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  countDocument,
  findText,
  insertText,
  NotOffered,
  removeBullets,
} from "../src/contracts.ts";
import { plannedContracts, plannedIds } from "../src/planned.ts";
import { DOCUMENT, functions, once } from "./fixture.ts";

const google = { body: DOCUMENT, status: 200 };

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
  assert.ok(plannedIds.length > 20);
  assert.ok(plannedIds.every((id) => id.startsWith("google-docs::")));
  assert.equal(new Set(plannedIds).size, plannedIds.length);
  const { run, sent } = withConnect(functions(), google);
  const restore = plannedContracts.find(
    (each) => each.id === "google-docs::versions::restore"
  );
  assert.ok(restore !== undefined);
  const result = await run(call(restore, { document_id: "doc1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.reason, /cannot restore/u);
  assert.match(result.failure.planned_route, /browser/u);
  assert.deepEqual(sent, []);
});
