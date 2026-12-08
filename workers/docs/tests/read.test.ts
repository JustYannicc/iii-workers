// Reading documents on a test worker with a stand-in for connect: what is asked of Google, and
// what the answer becomes. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { request } from "signalbox-connect/contracts";
import { withConnect } from "signalbox-connect/testing";

import { getDocument, getText, TabNotFound } from "../src/contracts.ts";
import { BODY, DOCUMENT, functions } from "./fixture.ts";

const google = { body: DOCUMENT, status: 200 };

await test("text asks for every tab's content and gives each paragraph with its indexes, tables included", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(getText, { account: "work", document_id: "doc1" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/documents/doc1",
      query: { includeTabsContent: "true" },
      service: "docs",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "doc1",
    end_index: 21,
    next_index: null,
    paragraphs: [
      { end_index: 7, start_index: 1, style: "HEADING_1", text: "Hello\n" },
      { end_index: 10, start_index: 7, style: "NORMAL_TEXT", text: "￼x\n" },
      { end_index: 19, start_index: 13, style: null, text: "cell!\n" },
      { end_index: 21, start_index: 20, style: null, text: "\n" },
    ],
    revision_id: "rev1",
    tab_id: "t.0",
    tabs: [
      { nesting_level: 0, parent_tab_id: null, tab_id: "t.0", title: "Tab 1" },
      {
        nesting_level: 1,
        parent_tab_id: "t.0",
        tab_id: "t.notes",
        title: "Notes",
      },
    ],
    title: "Garden plans",
  });
});

await test("text reads a nested tab by its id", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(
    call(getText, { document_id: "doc1", tab_id: "t.notes" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.tab_id, "t.notes");
  assert.deepEqual(result.success.paragraphs, [
    { end_index: 4, start_index: 1, style: null, text: "ab\n" },
  ]);
});

await test("a tab the document does not have is TabNotFound, naming the tabs it has", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(
    call(getText, { document_id: "doc1", tab_id: "t.gone" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof TabNotFound);
  assert.deepEqual(result.failure.tabs, ["t.0", "t.notes"]);
});

await test("a long text comes in parts that meet: next_index is where the next part starts", async () => {
  const { run } = withConnect(functions({ textMaxChars: 4 }), google);
  const first = await run(call(getText, { document_id: "doc1" }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success.paragraphs, [
    { end_index: 5, start_index: 1, style: "HEADING_1", text: "Hell" },
  ]);
  assert.equal(first.success.next_index, 5);
  const second = await run(
    call(getText, { document_id: "doc1", from_index: 5 })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(second.success.paragraphs, [
    { end_index: 7, start_index: 5, style: "HEADING_1", text: "o\n" },
    { end_index: 9, start_index: 7, style: "NORMAL_TEXT", text: "￼x" },
  ]);
  assert.equal(second.success.next_index, 9);
});

await test("get answers Google's elements with the tab's named ranges, header ids and style", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(getDocument, {
      document_id: "doc1",
      suggestions_view_mode: "PREVIEW_SUGGESTIONS_ACCEPTED",
    })
  );
  assert.deepEqual(sent[0]?.query, {
    includeTabsContent: "true",
    suggestionsViewMode: "PREVIEW_SUGGESTIONS_ACCEPTED",
  });
  assert.ok(result._tag === "Success");
  const { content, ...rest } = result.success;
  assert.deepEqual(content, BODY);
  assert.deepEqual(
    { ...rest, tabs: rest.tabs.length },
    {
      document_id: "doc1",
      document_style: { marginTop: { magnitude: 72, unit: "PT" } },
      end_index: 21,
      footer_ids: [],
      footnote_ids: [],
      header_ids: ["kix.header1"],
      named_ranges: [
        {
          name: "greeting",
          named_range_id: "kix.range1",
          ranges: [{ end_index: 6, start_index: 1 }],
        },
      ],
      next_index: null,
      revision_id: "rev1",
      tab_id: "t.0",
      tabs: 2,
      title: "Garden plans",
    }
  );
});

await test("get carries at most getMaxChars of JSON per part, the parts meet, and an element too large alone becomes a note", async () => {
  // The table alone is larger than an answer may be; every other element fits.
  const most = JSON.stringify(BODY[3]).length - 1;
  const { run } = withConnect(functions({ getMaxChars: most }), google);
  const parts: unknown[][] = [];
  let from: number | null | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each part starts where the one before ended
    const part = await run(
      call(getDocument, {
        document_id: "doc1",
        ...(from === undefined || from === null ? {} : { from_index: from }),
      })
    );
    assert.ok(part._tag === "Success");
    assert.ok(JSON.stringify(part.success.content).length <= most);
    parts.push([...part.success.content]);
    from = part.success.next_index;
  } while (from !== null && parts.length < 10);
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flat(), [
    BODY[0],
    BODY[1],
    BODY[2],
    {
      endIndex: 20,
      omitted:
        "too large for one answer: read its text with docs::documents::text, or raise the getMaxChars setting",
      startIndex: 10,
    },
    BODY[4],
  ]);
});

await test("a document id that could leave its path is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(call(getText, { document_id: "../x" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("the wide event names the document and counts, never its title or text", async () => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, () => Effect.succeed({ account: "work", ...google }))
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
    call(getText, { document_id: "doc1" }).pipe(Effect.provide(layer))
  );
  await Effect.runPromise(
    waitFor("the text's wide event", () =>
      events.some((each) => "document" in each)
    )
  );
  const event = JSON.stringify(events.find((each) => "document" in each));
  assert.match(event, /"id":"doc1"/u);
  assert.match(event, /"paragraphs":4/u);
  for (const secret of ["Garden plans", "Hello", "cell!", "Notes"]) {
    assert.equal(event.includes(secret), false, secret);
  }
});
