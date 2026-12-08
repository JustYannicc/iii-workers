// A message's MIME tree as text and attachments.
import assert from "node:assert/strict";
import { test } from "node:test";

import { bodyOf, htmlToText } from "../src/body.ts";
import { b64 } from "./harness.ts";

await test("plain text is preferred over HTML in an alternative inside a mixed message", () => {
  const { attachments, text } = bodyOf({
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          {
            body: { data: b64("Hi Ada,\r\nsee the file."), size: 20 },
            mimeType: "text/plain",
          },
          {
            body: { data: b64("<p>Hi Ada,</p>"), size: 14 },
            mimeType: "text/html",
          },
        ],
      },
      {
        body: { attachmentId: "att1", size: 2048 },
        filename: "plan.pdf",
        mimeType: "application/pdf",
        partId: "1",
      },
    ],
  });
  assert.equal(text, "Hi Ada,\nsee the file.");
  assert.deepEqual(attachments, [
    {
      attachment_id: "att1",
      filename: "plan.pdf",
      mime_type: "application/pdf",
      part_id: "1",
      size: 2048,
    },
  ]);
});

await test("HTML alone is turned into readable text", () => {
  const { text } = bodyOf({
    body: {
      data: b64(
        '<html><head><style>p{color:red}</style></head><body><p>Hello&nbsp;<b>Ada</b> &amp; Bo</p><ul><li>one</li><li>two</li></ul>Line<br>break <a href="https://example.com/x">here</a><script>alert(1)</script></body></html>'
      ),
    },
    mimeType: "text/html",
  });
  assert.equal(
    text,
    "Hello Ada & Bo\n\n- one\n- two\nLine\nbreak here (https://example.com/x)"
  );
});

await test("a part in another character set is read in it", () => {
  const latin1 = Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65]).toString(
    "base64url"
  );
  const { text } = bodyOf({
    body: { data: latin1 },
    headers: [
      { name: "Content-Type", value: 'text/plain; charset="ISO-8859-1"' },
    ],
    mimeType: "text/plain",
  });
  assert.equal(text, "Grüße");
});

await test("a text file attached is an attachment, not the body", () => {
  const { attachments, text } = bodyOf({
    mimeType: "multipart/mixed",
    parts: [
      { body: { data: b64("Body") }, mimeType: "text/plain" },
      {
        body: { attachmentId: "a2", size: 4 },
        filename: "notes.txt",
        headers: [
          {
            name: "Content-Disposition",
            value: 'attachment; filename="notes.txt"',
          },
        ],
        mimeType: "text/plain",
      },
    ],
  });
  assert.equal(text, "Body");
  assert.equal(attachments.length, 1);
});

await test("links whose text is their address are not repeated", () => {
  assert.equal(
    htmlToText('<a href="https://example.com">https://example.com</a>'),
    "https://example.com"
  );
});

await test("HTML nested deeper than the call stack still reads", () => {
  const html = `${"<div>".repeat(20_000)}deep${"</div>".repeat(20_000)}`;
  assert.equal(htmlToText(html), "deep");
});

await test("in a mixed message the HTML body and a plain footer are both read, in order", () => {
  const { text } = bodyOf({
    mimeType: "multipart/mixed",
    parts: [
      { body: { data: b64("<p>The real body</p>") }, mimeType: "text/html" },
      { body: { data: b64("-- list footer") }, mimeType: "text/plain" },
    ],
  });
  assert.equal(text, "The real body\n\n-- list footer");
});

await test("a text attachment in another character set is listed with it", () => {
  const { attachments } = bodyOf({
    body: { attachmentId: "a1", size: 3 },
    filename: "list.csv",
    headers: [
      {
        name: "Content-Type",
        value: 'text/csv; charset="ISO-8859-1"; name="list.csv"',
      },
    ],
    mimeType: "text/csv",
  });
  assert.equal(attachments[0]?.mime_type, "text/csv; charset=ISO-8859-1");
});
