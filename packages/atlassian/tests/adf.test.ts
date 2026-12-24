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

test("a day that is none reads as nothing, not as a crash", () => {
  assert.equal(day("1767225600000"), "2026-01-01");
  assert.deepEqual(["9e99", "9".repeat(20), "8640000000000000", ""].map(day), [
    "",
    "",
    "",
    "",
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
