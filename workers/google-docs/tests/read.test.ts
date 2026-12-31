// Reading documents on a test worker with a stand-in for connect: what is asked of Google, and
// what the answer becomes. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { bytesOf } from "google-suite/answer-size";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  countDocument,
  findText,
  getDocument,
  getText,
  TabNotFound,
} from "../src/contracts.ts";
import { BODY, DOCUMENT, documentWith, functions, textRun } from "./fixture.ts";

const google = { body: DOCUMENT, status: 200 };

test("text asks for every tab's content and gives each paragraph with its indexes, tables included", async () => {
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
      service: "google-docs",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    document_id: "doc1",
    end_index: 21,
    next_index: null,
    paragraphs: [
      {
        cell: null,
        end_index: 7,
        start_index: 1,
        style: "HEADING_1",
        text: "Hello\n",
      },
      {
        cell: null,
        end_index: 10,
        start_index: 7,
        style: "NORMAL_TEXT",
        text: "￼x\n",
      },
      {
        cell: { column: 0, row: 0, table_start_index: 10 },
        end_index: 19,
        start_index: 13,
        style: null,
        text: "cell!\n",
      },
      { cell: null, end_index: 21, start_index: 20, style: null, text: "\n" },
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
    tables: [{ columns: 1, end_index: 20, rows: 1, start_index: 10 }],
    title: "Garden plans",
  });
});

test("text reads a nested tab by its id", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(
    call(getText, { document_id: "doc1", tab_id: "t.notes" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.tab_id, "t.notes");
  assert.deepEqual(result.success.paragraphs, [
    { cell: null, end_index: 4, start_index: 1, style: null, text: "ab\n" },
  ]);
});

test("a tab the document does not have is TabNotFound, naming the tabs it has", async () => {
  const { run } = withConnect(functions(), google);
  const result = await run(
    call(getText, { document_id: "doc1", tab_id: "t.gone" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof TabNotFound);
  assert.deepEqual(result.failure.tabs, ["t.0", "t.notes"]);
});

test("a long text comes in parts that meet: next_index is where the next part starts", async () => {
  const { run } = withConnect(functions({ textMaxChars: 4 }), google);
  const first = await run(call(getText, { document_id: "doc1" }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success.paragraphs, [
    {
      cell: null,
      end_index: 5,
      start_index: 1,
      style: "HEADING_1",
      text: "Hell",
    },
  ]);
  assert.equal(first.success.next_index, 5);
  const second = await run(
    call(getText, { document_id: "doc1", from_index: 5 })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(second.success.paragraphs, [
    {
      cell: null,
      end_index: 7,
      start_index: 5,
      style: "HEADING_1",
      text: "o\n",
    },
    {
      cell: null,
      end_index: 9,
      start_index: 7,
      style: "NORMAL_TEXT",
      text: "￼x",
    },
  ]);
  assert.equal(second.success.next_index, 9);
});

/** The parts of a document as an agent reads them one after the other, `next` going back in. */
const everyPart = async <A extends { readonly next_index: number | null }>(
  read: (from: number | undefined) => Promise<A>
) => {
  const parts = [await read(undefined)];
  for (let at = parts[0]?.next_index ?? null; at !== null;) {
    // oxlint-disable-next-line no-await-in-loop -- each part says where the next one starts.
    const part = await read(at);
    assert.ok(part.next_index === null || part.next_index > at, "no further");
    parts.push(part);
    at = part.next_index;
  }
  return parts;
};

const lineAt = (start: number, content: string) => ({
  endIndex: start + content.length,
  paragraph: { elements: [textRun(start, content)] },
  startIndex: start,
});
const linesLike = (count: number, content: string) =>
  Array.from({ length: count }, (_, at) =>
    lineAt(1 + at * content.length, content)
  );

test.each([
  ["many short lines", linesLike(4000, "ab\n")],
  [
    "text of three bytes a character",
    linesLike(600, `${"\u6F22".repeat(99)}\n`),
  ],
  ["one endless paragraph", [lineAt(1, `${"\u{1F331}".repeat(40_000)}\n`)]],
])(
  "%s: every part of the text is small enough to arrive, and together they are all of it",
  async (_, lines) => {
    const { run: ask } = withConnect(
      functions(),
      documentWith([{ endIndex: 1, sectionBreak: {} }, ...lines])
    );
    const parts = await everyPart(async (from) => {
      const part = await ask(
        call(getText, {
          document_id: "doc2",
          ...(from !== undefined && { from_index: from }),
        })
      );
      assert.ok(part._tag === "Success");
      return part.success;
    });
    assert.ok(parts.length > 1);
    for (const part of parts) {
      assert.ok(bytesOf(JSON.stringify(part)) < 90_000);
    }
    assert.equal(
      parts
        .flatMap(({ paragraphs }) => paragraphs.map((each) => each.text))
        .join(""),
      lines
        .flatMap(({ paragraph }) =>
          paragraph.elements.map((each) => each.textRun.content)
        )
        .join("")
    );
  }
);

test("a match too long for an answer is given with its beginning, and still says where it ends", async () => {
  const { run: ask } = withConnect(
    functions(),
    documentWith([
      { endIndex: 1, sectionBreak: {} },
      lineAt(1, `${"\u6F22".repeat(30_000)}\n`),
    ])
  );
  const result = await ask(
    call(findText, { document_id: "doc2", find: "\u6F22+", regex: true })
  );
  assert.ok(result._tag === "Success");
  const [match] = result.success.matches;
  assert.equal(match?.end_index, 30_001);
  assert.ok((match?.text.length ?? 0) > 5000);
  assert.ok(bytesOf(JSON.stringify(result.success)) < 90_000);
});

test("a document with undecided suggestions says that new and old text are both in it", async () => {
  const run1 = { ...textRun(1, "old"), endIndex: 4 };
  const { textRun: old } = run1;
  const { run: ask } = withConnect(
    functions(),
    documentWith([
      { endIndex: 1, sectionBreak: {} },
      {
        endIndex: 5,
        paragraph: {
          elements: [
            { ...run1, textRun: { ...old, suggestedDeletionIds: ["s1"] } },
            textRun(4, "\n"),
          ],
        },
        startIndex: 1,
      },
    ])
  );
  const input = { document_id: "doc2" };
  const notes = async (run: typeof ask) => {
    const answers = await Promise.all([
      run(call(getText, input)),
      run(call(getDocument, input)),
      run(call(countDocument, input)),
      run(call(findText, { ...input, find: "o" })),
    ]);
    return answers.map((answer) => {
      assert.ok(answer._tag === "Success");
      return answer.success.suggestions;
    });
  };
  const [text = "", json = "", count = "", found = ""] = await notes(ask);
  assert.match(text, /unmarked here/u);
  assert.match(json, /marked by suggestedInsertionIds/u);
  assert.match(count, /both counted/u);
  assert.match(found, /a match can be in text they want added or deleted/u);
  // One nobody suggested anything to says nothing, whatever its text looks like.
  const { run: clean } = withConnect(
    functions(),
    documentWith([
      { endIndex: 1, sectionBreak: {} },
      lineAt(1, 'o "suggestedDeletionIds":["s1"]\n'),
    ])
  );
  assert.deepEqual(await notes(clean), [
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

test("get answers Google's elements with the tab's named ranges, header ids and style", async () => {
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
      lists_cut: false,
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

test("get answers at most getMaxChars per part, the parts meet, and an element too large alone becomes a note", async () => {
  // Twenty paragraphs of 80 characters, and a table far larger than an answer in the middle.
  const lines = Array.from({ length: 20 }, (_, n) => ({
    endIndex: 1 + (n + 1) * 81,
    paragraph: { elements: [textRun(1 + n * 81, `${"x".repeat(80)}\n`)] },
    startIndex: 1 + n * 81,
  }));
  const table = {
    endIndex: 1700,
    startIndex: 1621,
    table: { note: "y".repeat(5000), tableRows: [] },
  };
  const body = [
    { endIndex: 1, sectionBreak: {} },
    ...lines.slice(0, 20),
    table,
    {
      endIndex: 1702,
      paragraph: { elements: [textRun(1700, "z\n")] },
      startIndex: 1700,
    },
  ];
  const most = 1000;
  const { run: ask } = withConnect(
    functions({ getMaxChars: most }),
    documentWith(body)
  );
  const parts: unknown[][] = [];
  let from: number | null | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each part starts where the one before ended
    const part = await ask(
      call(getDocument, {
        document_id: "doc2",
        ...(from === undefined || from === null ? {} : { from_index: from }),
      })
    );
    assert.ok(part._tag === "Success");
    const {
      content,
      document_style,
      footer_ids,
      footnote_ids,
      header_ids,
      named_ranges,
    } = part.success;
    const carried = JSON.stringify({
      content,
      document_style,
      footer_ids,
      footnote_ids,
      header_ids,
      named_ranges,
    });
    assert.ok(carried.length <= most, `${carried.length} > ${most}`);
    parts.push([...content]);
    from = part.success.next_index;
  } while (from !== null && parts.length < 50);
  assert.ok(parts.length > 1);
  assert.deepEqual(
    parts.flat(),
    body.map((element) =>
      element === table
        ? {
            endIndex: 1700,
            omitted:
              "too large for one answer: read its text with google-docs::documents::text",
            startIndex: 1621,
          }
        : element
    )
  );
});

test("named ranges beyond a quarter of an answer are cut, and lists_cut says so", async () => {
  const many = Object.fromEntries(
    Array.from({ length: 50 }, (_, n) => [
      `range${n}`,
      {
        name: `range${n}`,
        namedRanges: [
          {
            name: `range${n}`,
            namedRangeId: `kix.r${n}`,
            ranges: [{ endIndex: 2, startIndex: 1 }],
          },
        ],
      },
    ])
  );
  const { run: ask } = withConnect(
    functions({ getMaxChars: 1000 }),
    documentWith([{ endIndex: 1, sectionBreak: {} }], many)
  );
  const result = await ask(call(getDocument, { document_id: "doc2" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.lists_cut, true);
  assert.ok(result.success.named_ranges.length > 0);
  assert.ok(JSON.stringify(result.success.named_ranges).length <= 250);
});

test("a cut never splits a character outside the basic plane in two", async () => {
  const { run: ask } = withConnect(
    functions({ textMaxChars: 3 }),
    documentWith([
      { endIndex: 1, sectionBreak: {} },
      {
        endIndex: 8,
        paragraph: { elements: [textRun(1, "ab\u{1F331}cd\n")] },
        startIndex: 1,
      },
    ])
  );
  const first = await ask(call(getText, { document_id: "doc2" }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.paragraphs[0]?.text, "ab");
  assert.equal(first.success.next_index, 3);
  const second = await ask(
    call(getText, { document_id: "doc2", from_index: 3 })
  );
  assert.ok(second._tag === "Success");
  assert.equal(second.success.paragraphs[0]?.text, "\u{1F331}c");
});

test("a document id that could leave its path is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(call(getText, { document_id: "../x" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("the wide event names the document and counts, never its title or text", async () => {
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
