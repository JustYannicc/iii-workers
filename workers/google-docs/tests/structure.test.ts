// Page setup, named styles, sections, headers, footers, footnotes, tabs and images on a test worker
// with a stand-in for connect: the request each sends, and what it reads from Google's reply.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createFooter,
  createFootnote,
  createHeader,
  createTab,
  deleteHeader,
  deletePositionedObject,
  deleteTab,
  insertSectionBreak,
  replaceImage,
  updateDocumentStyle,
  updateNamedStyle,
  updateSectionStyle,
  updateTab,
} from "../src/contracts.ts";
import { once } from "./fixture.ts";

await test("page setup names the style's own fields and the tab", async () => {
  const { request } = await once(updateDocumentStyle, {
    document_id: "doc1",
    style: { marginTop: { magnitude: 36, unit: "PT" } },
    tab_id: "t.0",
  });
  assert.deepEqual(request, {
    updateDocumentStyle: {
      documentStyle: { marginTop: { magnitude: 36, unit: "PT" } },
      fields: "marginTop",
      tabId: "t.0",
    },
  });
});

await test("a named style names its type and each nested field", async () => {
  const { request } = await once(updateNamedStyle, {
    document_id: "doc1",
    named_style_type: "HEADING_1",
    paragraph_style: { spaceAbove: { magnitude: 12, unit: "PT" } },
    text_style: { bold: true },
  });
  assert.deepEqual(request, {
    updateNamedStyle: {
      fields: "namedStyleType,textStyle.bold,paragraphStyle.spaceAbove",
      namedStyle: {
        namedStyleType: "HEADING_1",
        paragraphStyle: { spaceAbove: { magnitude: 12, unit: "PT" } },
        textStyle: { bold: true },
      },
    },
  });
  const nothing = await once(updateNamedStyle, {
    document_id: "doc1",
    named_style_type: "TITLE",
  });
  assert.equal(nothing.result._tag, "Failure");
  assert.equal(nothing.sent.length, 0);
});

await test("sections break on the next page unless told, and take a column layout", async () => {
  const section = await once(insertSectionBreak, {
    document_id: "doc1",
    index: 5,
  });
  assert.deepEqual(section.request, {
    insertSectionBreak: { location: { index: 5 }, sectionType: "NEXT_PAGE" },
  });
  const columns = await once(updateSectionStyle, {
    document_id: "doc1",
    end_index: 10,
    start_index: 1,
    style: { columnProperties: [{}, {}] },
  });
  assert.deepEqual(columns.request, {
    updateSectionStyle: {
      fields: "columnProperties",
      range: { endIndex: 10, startIndex: 1 },
      sectionStyle: { columnProperties: [{}, {}] },
    },
  });
});

await test("headers, footers and footnotes answer the id their text goes into", async () => {
  const header = await once(createHeader, { document_id: "doc1" }, [
    { createHeader: { headerId: "kix.h1" } },
  ]);
  assert.deepEqual(header.request, { createHeader: { type: "DEFAULT" } });
  assert.ok(header.result._tag === "Success");
  assert.equal(header.result.success.header_id, "kix.h1");

  const footer = await once(
    createFooter,
    { document_id: "doc1", section_break_index: 0 },
    [{ createFooter: { footerId: "kix.f1" } }]
  );
  assert.deepEqual(footer.request, {
    createFooter: { sectionBreakLocation: { index: 0 }, type: "DEFAULT" },
  });
  assert.ok(footer.result._tag === "Success");
  assert.equal(footer.result.success.footer_id, "kix.f1");

  const note = await once(createFootnote, { document_id: "doc1", index: 3 }, [
    { createFootnote: { footnoteId: "kix.fn1" } },
  ]);
  assert.deepEqual(note.request, {
    createFootnote: { location: { index: 3 } },
  });
  assert.ok(note.result._tag === "Success");
  assert.equal(note.result.success.footnote_id, "kix.fn1");

  const gone = await once(deleteHeader, {
    document_id: "doc1",
    header_id: "kix.h1",
  });
  assert.deepEqual(gone.request, { deleteHeader: { headerId: "kix.h1" } });
});

await test("tabs are made with their properties, renamed with only what changes, and deleted", async () => {
  const made = await once(
    createTab,
    { document_id: "doc1", icon_emoji: "🌱", title: "Notes" },
    [
      {
        addDocumentTab: {
          tabProperties: {
            iconEmoji: "🌱",
            index: 1,
            nestingLevel: 0,
            tabId: "t.abc",
            title: "Notes",
          },
        },
      },
    ]
  );
  assert.deepEqual(made.request, {
    addDocumentTab: { tabProperties: { iconEmoji: "🌱", title: "Notes" } },
  });
  assert.ok(made.result._tag === "Success");
  assert.deepEqual(made.result.success.tab, {
    icon_emoji: "🌱",
    index: 1,
    nesting_level: 0,
    parent_tab_id: null,
    tab_id: "t.abc",
    title: "Notes",
  });
  const renamed = await once(updateTab, {
    document_id: "doc1",
    tab_id: "t.abc",
    title: "Ideas",
  });
  assert.deepEqual(renamed.request, {
    updateDocumentTabProperties: {
      fields: "title",
      tabProperties: { tabId: "t.abc", title: "Ideas" },
    },
  });
  const unchanged = await once(updateTab, {
    document_id: "doc1",
    tab_id: "t.abc",
  });
  assert.equal(unchanged.result._tag, "Failure");
  assert.equal(unchanged.sent.length, 0);
  const deleted = await once(deleteTab, {
    document_id: "doc1",
    tab_id: "t.abc",
  });
  assert.deepEqual(deleted.request, { deleteTab: { tabId: "t.abc" } });
});

await test("an image is replaced by address with Google's one method, and a positioned one removed", async () => {
  const replaced = await once(replaceImage, {
    document_id: "doc1",
    object_id: "kix.image1",
    uri: "https://example.com/new.png",
  });
  assert.deepEqual(replaced.request, {
    replaceImage: {
      imageObjectId: "kix.image1",
      imageReplaceMethod: "CENTER_CROP",
      uri: "https://example.com/new.png",
    },
  });
  const removed = await once(deletePositionedObject, {
    document_id: "doc1",
    object_id: "kix.pos1",
  });
  assert.deepEqual(removed.request, {
    deletePositionedObject: { objectId: "kix.pos1" },
  });
});

await test("a header for one tab names it through the first section break, and a named style's mask always names its type", async () => {
  const header = await once(
    createHeader,
    { document_id: "doc1", tab_id: "t.notes" },
    [{ createHeader: { headerId: "kix.h2" } }]
  );
  assert.deepEqual(header.request, {
    createHeader: {
      sectionBreakLocation: { index: 0, tabId: "t.notes" },
      type: "DEFAULT",
    },
  });
  const styled = await once(updateNamedStyle, {
    document_id: "doc1",
    fields: "textStyle.bold",
    named_style_type: "HEADING_2",
    text_style: { bold: true },
  });
  assert.deepEqual(styled.request, {
    updateNamedStyle: {
      fields: "namedStyleType,textStyle.bold",
      namedStyle: { namedStyleType: "HEADING_2", textStyle: { bold: true } },
    },
  });
});

await test("a named style's mask of * stays as Google takes it", async () => {
  const { request } = await once(updateNamedStyle, {
    document_id: "doc1",
    fields: "*",
    named_style_type: "NORMAL_TEXT",
  });
  assert.deepEqual(request, {
    updateNamedStyle: {
      fields: "*",
      namedStyle: { namedStyleType: "NORMAL_TEXT" },
    },
  });
});
