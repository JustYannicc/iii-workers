import assert from "node:assert/strict";
import { test } from "node:test";

import { fromAdf, toAdf } from "../src/adf.ts";

await test("text becomes paragraphs at blank lines and line breaks within them", () => {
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

await test("text written as ADF reads back the same", () => {
  const text = "One\ntwo\n\nThree";
  assert.equal(fromAdf(toAdf(text)), text);
});

await test("reading keeps lists, headings, mentions, cards and status by what they show", () => {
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

await test("a field without a document is null, and a string is its own text", () => {
  assert.equal(fromAdf(null), null);
  assert.equal(fromAdf("plain"), "plain");
});

const paragraph = (text: string) => ({
  content: [{ text, type: "text" }],
  type: "paragraph",
});

await test("a list item's second paragraph is not run into its first", () => {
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
