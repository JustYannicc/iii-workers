// The message built for Gmail: line ends, encoded headers, MIME parts and their boundaries.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compose,
  encodedWords,
  parseAddress,
  splitAddresses,
} from "../src/mime.ts";

const ada = { email: "ada@example.com", name: "Ada Lovelace" };
const fixed = () => "=_b";

/** RFC 2047 words back to text, as a mail program reads them. */
const decodeWords = (value: string) =>
  value
    .replaceAll(/\?=\s+=\?/gu, "?==?")
    .replaceAll(/[=]\?UTF-8\?B\?(?<data>[^?]*)\?=/gu, (_, data: string) =>
      Buffer.from(data, "base64").toString("utf-8")
    );

const headerOf = (message: string, name: string) => {
  const head = message.split("\r\n\r\n")[0] ?? "";
  const unfolded = head.replaceAll("\r\n ", " ");
  return (
    unfolded
      .split("\r\n")
      .find((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
      ?.slice(name.length + 2) ?? null
  );
};

await test("a plain message: CRLF only, headers, and the text as UTF-8 base64", () => {
  const message = compose({
    attachments: [],
    bcc: [],
    cc: [{ email: "bo@example.com", name: null }],
    subject: "Plants",
    text: "Did you water them?\nThanks",
    to: [ada],
  });
  assert.equal(/(?<!\r)\n/u.test(message), false);
  assert.equal(headerOf(message, "To"), "Ada Lovelace <ada@example.com>");
  assert.equal(headerOf(message, "Cc"), "bo@example.com");
  assert.equal(headerOf(message, "Subject"), "Plants");
  assert.equal(headerOf(message, "MIME-Version"), "1.0");
  const body = message.split("\r\n\r\n").at(-1) ?? "";
  assert.equal(
    Buffer.from(body, "base64").toString("utf-8"),
    "Did you water them?\r\nThanks"
  );
});

await test("a subject and a name beyond ASCII become encoded words that read back the same", () => {
  const subject = "Grüße aus Zürich — 植物に水をやりましたか？".repeat(2);
  const message = compose({
    attachments: [],
    bcc: [],
    cc: [],
    subject,
    text: "",
    to: [{ email: "zoe@example.com", name: "Zoë Ünal" }],
  });
  for (const line of message.split("\r\n")) {
    assert.ok(line.length <= 78, `line too long: ${line}`);
  }
  assert.equal(decodeWords(headerOf(message, "Subject") ?? ""), subject);
  assert.equal(
    decodeWords(headerOf(message, "To") ?? ""),
    "Zoë Ünal <zoe@example.com>"
  );
});

await test("encoded words never cut a character in two", () => {
  for (const word of encodedWords("😀".repeat(40))) {
    assert.ok(word.length <= 75);
    const data = /\?B\?(?<data>.*)\?=/u.exec(word)?.groups?.data ?? "";
    assert.doesNotMatch(Buffer.from(data, "base64").toString("utf-8"), /�/u);
  }
});

await test("a name with punctuation is quoted", () => {
  const message = compose({
    attachments: [],
    bcc: [],
    cc: [],
    subject: "",
    text: "",
    to: [{ email: "ada@example.com", name: 'Lovelace, Ada "A."' }],
  });
  assert.equal(
    headerOf(message, "To"),
    String.raw`"Lovelace, Ada \"A.\"" <ada@example.com>`
  );
});

await test("text, HTML and a file: mixed around alternative, each part where it belongs", () => {
  let n = 0;
  const message = compose(
    {
      attachments: [
        {
          bytes: Buffer.from("a,b\n1,2\n"),
          filename: "Übersicht.csv",
          mime_type: "text/csv",
        },
      ],
      bcc: [],
      cc: [],
      html: "<p>Hi</p>",
      subject: "Report",
      text: "Hi",
      to: [ada],
    },
    () => `=_b${(n += 1)}`
  );
  const head = message.split("\r\n\r\n")[0] ?? "";
  assert.match(head, /Content-Type: multipart\/mixed; boundary="=_b2"/u);
  const parts = message.split("--=_b2");
  assert.equal(parts.length, 4, "preamble, two parts, closing");
  assert.match(parts[1] ?? "", /multipart\/alternative; boundary="=_b1"/u);
  assert.match(parts[1] ?? "", /text\/plain/u);
  assert.match(parts[1] ?? "", /text\/html/u);
  assert.match(
    parts[2] ?? "",
    /Content-Type: text\/csv;\r\n name="=\?UTF-8\?B\?/u
  );
  assert.match(parts[2] ?? "", /filename\*0\*=UTF-8''%C3%9Cbersicht\.csv/u);
  const file = (parts[2] ?? "").split("\r\n\r\n")[1] ?? "";
  assert.equal(Buffer.from(file, "base64").toString("utf-8"), "a,b\n1,2\n");
  assert.ok(message.trimEnd().endsWith("--=_b2--"));
});

await test("a reply carries In-Reply-To and References, one id per line", () => {
  const message = compose(
    {
      attachments: [],
      bcc: [],
      cc: [],
      in_reply_to: "<b@example.com>",
      references: ["<a@example.com>", "<b@example.com>"],
      subject: "Re: Plants",
      text: "Yes",
      to: [ada],
    },
    fixed
  );
  assert.equal(headerOf(message, "In-Reply-To"), "<b@example.com>");
  assert.equal(
    headerOf(message, "References"),
    "<a@example.com> <b@example.com>"
  );
});

await test("a line break in a header is refused, so nothing can add a header", () => {
  assert.throws(() =>
    compose({
      attachments: [],
      bcc: [],
      cc: [],
      subject: "Hi\r\nBcc: eve@example.com",
      text: "",
      to: [ada],
    })
  );
});

await test("addresses as people write them", () => {
  assert.deepEqual(parseAddress("Ada Lovelace <ada@example.com>"), ada);
  assert.deepEqual(parseAddress('"Lovelace, Ada" <ada@example.com>'), {
    email: "ada@example.com",
    name: "Lovelace, Ada",
  });
  assert.deepEqual(parseAddress(" ada@example.com "), {
    email: "ada@example.com",
    name: null,
  });
  assert.equal(parseAddress("ada"), null);
  assert.equal(parseAddress("ada@example.com\r\nBcc: x@example.com"), null);
  assert.deepEqual(
    splitAddresses('"Lovelace, Ada" <ada@example.com>, bo@example.com'),
    ['"Lovelace, Ada" <ada@example.com>', "bo@example.com"]
  );
});

await test("long names and file names fold, so no line passes 78 characters", () => {
  const message = compose(
    {
      attachments: [
        {
          bytes: Buffer.from("x"),
          filename: `${"ä".repeat(200)}.txt`,
          mime_type: "text/plain",
        },
        {
          bytes: Buffer.from("x"),
          filename: `${"a".repeat(200)}.txt`,
          mime_type: "text/plain",
        },
      ],
      bcc: [],
      cc: [],
      subject: "s".repeat(300),
      text: "",
      to: [{ email: "ada@example.com", name: "A".repeat(300) }],
    },
    fixed
  );
  for (const line of message.split("\r\n")) {
    assert.ok(
      line.length <= 78,
      `line of ${line.length}: ${line.slice(0, 40)}`
    );
  }
  const pieces = [
    ...message.matchAll(/filename\*\d+\*=(?:UTF-8'')?(?<piece>[^;\r]+)/gu),
  ]
    .map((each) => each.groups?.piece ?? "")
    .join("");
  assert.equal(
    decodeURIComponent(pieces),
    `${"ä".repeat(200)}.txt${"a".repeat(200)}.txt`
  );
  assert.equal(
    decodeWords(headerOf(message, "To") ?? ""),
    `${"A".repeat(300)} <ada@example.com>`
  );
});

await test("an escaped quote inside a name does not split the list", () => {
  assert.deepEqual(
    splitAddresses(String.raw`"A \"x, y\" B" <a@example.com>, b@example.com`),
    [String.raw`"A \"x, y\" B" <a@example.com>`, "b@example.com"]
  );
});
