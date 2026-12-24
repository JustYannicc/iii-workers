import assert from "node:assert/strict";

import { test } from "vitest";

import { fromAdf, toAdf } from "../src/adf.ts";

test("text becomes paragraphs at blank lines and line breaks within them", () => {
  assert.deepEqual(toAdf("First line\nsecond line\n\n\nNext"), {
    content: [
      {
        content: [
          { text: "First line", type: "text" },
          { type: "hardBreak" },
          { text: "second line", type: "text" },
        ],
        type: "paragraph",
      },
      { content: [{ text: "Next", type: "text" }], type: "paragraph" },
    ],
    type: "doc",
    version: 1,
  });
});

test("text written as ADF reads back the same", () => {
  const text = "One\ntwo\n\nThree";
  assert.equal(fromAdf(toAdf(text)), text);
});

test("reading keeps lists, headings, mentions, cards and status by what they show", () => {
  const document = {
    content: [
      {
        content: [{ text: "Steps", type: "text" }],
        type: "heading",
      },
      {
        content: [
          {
            content: [
              {
                content: [
                  { text: "Ask ", type: "text" },
                  { attrs: { id: "x", text: "@Ada" }, type: "mention" },
                ],
                type: "paragraph",
              },
            ],
            type: "listItem",
          },
          {
            content: [
              {
                content: [
                  {
                    attrs: { url: "https://example.com/a" },
                    type: "inlineCard",
                  },
                  { text: " ", type: "text" },
                  { attrs: { text: "DONE" }, type: "status" },
                ],
                type: "paragraph",
              },
            ],
            type: "listItem",
          },
        ],
        type: "bulletList",
      },
    ],
    type: "doc",
    version: 1,
  };
  assert.equal(
    fromAdf(document),
    "Steps\n\n- Ask @Ada\n- https://example.com/a [DONE]"
  );
});

const day = (timestamp: string) =>
  fromAdf({ attrs: { timestamp }, type: "date" });

test("a day that is none reads as a gap, not as a crash", () => {
  assert.equal(day("1767225600000"), "2026-01-01");
  assert.deepEqual(["9e99", "9".repeat(20), "8640000000000000", ""].map(day), [
    "[…]",
    "[…]",
    "[…]",
    "[…]",
  ]);
});

test("a field without a document is null, and a string is its own text", () => {
  assert.equal(fromAdf(null), null);
  assert.equal(fromAdf("plain"), "plain");
});

const paragraph = (text: string) => ({
  content: [{ text, type: "text" }],
  type: "paragraph",
});

test("a list item's second paragraph is not run into its first", () => {
  const document = {
    content: [
      {
        content: [
          { content: [paragraph("one"), paragraph("two")], type: "listItem" },
        ],
        type: "bulletList",
      },
    ],
    type: "doc",
  };
  assert.equal(fromAdf(document), "- one\n  two");
});

const doc = (...content: readonly object[]) => ({ content, type: "doc" });

test("what has no words leaves a sign where it stands, and one for all that is inside it", () => {
  const picture = {
    content: [{ attrs: { id: "m-1" }, type: "media" }, paragraph("The roof")],
    type: "mediaSingle",
  };
  assert.equal(
    fromAdf(doc(paragraph("Look"), picture, paragraph("Bye"))),
    "Look\n\n[…]\n\nThe roof\n\nBye"
  );
  const inline = {
    content: [
      { text: "Do ", type: "text" },
      { attrs: { extensionKey: "x" }, type: "inlineExtension" },
      { text: " delete it", type: "text" },
    ],
    type: "paragraph",
  };
  assert.equal(fromAdf(doc(inline)), "Do […] delete it");
  // Nothing is left out of what only holds other things, or holds nothing.
  assert.equal(fromAdf(doc({ type: "paragraph" }, { type: "bulletList" })), "");
  let deep = doc(paragraph("the end"));
  for (let depth = 0; depth < 70; depth += 1) {
    deep = doc(deep);
  }
  assert.equal(fromAdf(deep), "[…]");
});

const inline = (...content: readonly object[]) => ({
  content,
  type: "paragraph",
});
const text = (words: string, ...marks: readonly string[]) => ({
  marks: marks.map((type) => ({ type })),
  text: words,
  type: "text",
});

const task = (words: string) => ({ content: [text(words)], type: "taskItem" });

test("words are never joined across something that says nothing, wherever it stands", () => {
  for (const nothing of [
    { attrs: { extensionKey: "x" }, type: "inlineExtension" },
    { attrs: { id: "m-1" }, type: "mediaInline" },
    { attrs: { text: "Type here" }, type: "placeholder" },
    { attrs: { data: {} }, type: "inlineCard" },
    { attrs: { timestamp: "soon" }, type: "date" },
    { attrs: {}, type: "emoji" },
  ]) {
    const line = inline(text("Do "), nothing, text(" delete it"));
    assert.equal(fromAdf(doc(line)), "Do […] delete it", nothing.type);
    // Inside a part that has a sign of its own, too.
    assert.equal(
      fromAdf(doc({ content: [line], type: "expand" })),
      "[…]\n\nDo […] delete it",
      nothing.type
    );
  }
  assert.equal(
    fromAdf(
      doc({ content: [task("Do not"), task("delete it")], type: "taskList" })
    ),
    "[…]\n\nDo not\n\ndelete it"
  );
});

test("what is struck out reads so, words or not", () => {
  const strike = [{ type: "strike" }];
  assert.equal(
    fromAdf(
      doc(
        inline(text("Do "), text("not", "strike", "strong"), text(" ask "), {
          attrs: { text: "@Ada" },
          marks: strike,
          type: "mention",
        })
      )
    ),
    "Do ~~not~~ ask ~~@Ada~~"
  );
});
