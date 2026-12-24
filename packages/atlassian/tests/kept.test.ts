// A formatted text taken apart: what a line can show of it, and the parts it cannot, which stay.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { keptSaid, partedIn } from "../src/index.ts";

const text = (value: string) => ({ text: value, type: "text" });
const paragraph = (...content: readonly Schema.JsonObject[]) => ({
  content,
  type: "paragraph",
});
const doc = (...content: readonly Schema.JsonObject[]) => ({
  content,
  type: "doc",
  version: 1,
});
const media = (id: string) => ({ attrs: { id, type: "file" }, type: "media" });
const picture = (id: string) => ({
  attrs: { layout: "center" },
  content: [media(id)],
  type: "mediaSingle",
});

const cell = (...content: readonly Schema.JsonObject[]) => ({
  content: [{ content: [{ content, type: "tableCell" }], type: "tableRow" }],
  type: "table",
});

test("a text a line can show whole keeps nothing", () => {
  const plain = doc(
    { attrs: { level: 2 }, content: [text("Goal")], type: "heading" },
    paragraph(
      text("Ask "),
      { attrs: { id: "u-1", text: "@Ada" }, type: "mention" },
      { type: "hardBreak" }
    ),
    { type: "rule" }
  );
  assert.deepEqual(partedIn(plain), { kept: [], rest: plain, shown: plain });
  assert.deepEqual(partedIn("a string"), {
    kept: [],
    rest: "a string",
    shown: "a string",
  });
  assert.deepEqual(partedIn(null), { kept: [], rest: null, shown: null });
});

test("each part no line can show comes out whole, at any depth, in the order it stands", () => {
  const macro = { attrs: { extensionKey: "toc" }, type: "extension" };
  const special = {
    attrs: { id: "here", text: "@here", userType: "SPECIAL" },
    type: "mention",
  };
  const { kept, rest, shown } = partedIn(
    doc(
      paragraph(text("Look, "), special),
      picture("a"),
      cell(paragraph(text("Tiles")), picture("b")),
      macro
    )
  );
  assert.deepEqual(kept, [special, picture("a"), picture("b"), macro]);
  assert.deepEqual(
    rest,
    doc(paragraph(text("Look, ")), cell(paragraph(text("Tiles"))))
  );
  // For the line, a sign stands where each of them does.
  const sign = paragraph(text("[…]"));
  assert.deepEqual(
    shown,
    doc(
      paragraph(text("Look, "), text("[…]")),
      sign,
      cell(paragraph(text("Tiles")), sign),
      sign
    )
  );
});

test("they are said by kind and number, a group of files by how many it holds", () => {
  const group = { content: [media("a"), media("b")], type: "mediaGroup" };
  const { kept } = partedIn(
    doc(
      group,
      { content: [paragraph(text("Inside"))], type: "expand" },
      picture("c"),
      { type: "brandNew" }
    )
  );
  assert.deepEqual(keptSaid(kept), [
    "3 pictures or files",
    "1 expandable section",
    "1 part only Jira can show",
  ]);
  assert.deepEqual(keptSaid([picture("a")]), ["1 picture or file"]);
});

test("how a text looks, and who is mentioned in the ordinary way, are no such parts", () => {
  const looks = doc(
    {
      ...paragraph({ ...text("Wide"), marks: [{ type: "strong" }] }),
      marks: [{ attrs: { fontSize: "small" }, type: "fontSize" }],
    },
    {
      attrs: { language: "ts" },
      content: [text("a()")],
      marks: [{ attrs: { mode: "wide" }, type: "breakout" }],
      type: "codeBlock",
    },
    paragraph({
      attrs: { id: "u-1", text: "@Ada", userType: "DEFAULT" },
      type: "mention",
    })
  );
  assert.deepEqual(partedIn(looks).kept, []);
});

test("a document that is none of Atlassian's stays whole", () => {
  const odd = { content: [paragraph(text("x"))], type: "doc", version: 9 };
  assert.deepEqual(partedIn(odd), { kept: [odd], rest: null, shown: "[…]" });
});

test("a sign in a heading or in code stands among its words", () => {
  const macro = { attrs: { extensionKey: "x" }, type: "inlineExtension" };
  for (const type of ["heading", "codeBlock", "paragraph"]) {
    const line = { content: [text("Do "), macro, text(" delete")], type };
    assert.deepEqual(
      partedIn(doc(line)).shown,
      doc({ content: [text("Do "), text("[…]"), text(" delete")], type }),
      type
    );
  }
});
