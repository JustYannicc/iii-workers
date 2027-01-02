// Every part of a mail that whoever gets it could see changes the line the person approves, or the
// draft cannot be sent at all: a whole mail is gone through part by part, with its message id left
// the same, so that only what is said of it can tell the difference.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  describeSendDraft,
  getDraft,
  NotWhatWasApproved,
  sendDraft,
} from "../src/contracts.ts";
import { allowed, lineOf, runs } from "./approvals.ts";
import { b64 } from "./harness.ts";

interface Header {
  readonly name: string;
  readonly value: string;
}
interface Leaf {
  readonly charset?: string;
  readonly filename?: string;
  readonly mimeType: string;
  readonly parts?: readonly Leaf[];
  readonly size?: number;
  readonly text?: string;
}
interface Mail {
  readonly files: readonly Leaf[];
  readonly headers: readonly Header[];
  readonly html: string;
  readonly plain: string;
}

const MAIL: Mail = {
  files: [{ filename: "plan.pdf", mimeType: "application/pdf", size: 900 }],
  headers: [
    { name: "From", value: "Bo <bo@example.com>" },
    { name: "To", value: "Ada <ada@example.com>" },
    { name: "Subject", value: "Lunch" },
    { name: "Date", value: "Thu, 24 Dec 2026 12:00:00 +0100" },
    { name: "Message-ID", value: "<a@example.com>" },
    { name: "MIME-Version", value: "1.0" },
  ],
  html: '<p>See <a href="https://example.com/menu">the menu</a> at noon.</p>',
  plain: "See the menu (https://example.com/menu) at noon.",
};

type Json = typeof Schema.Json.Type;
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

const partOf = (leaf: Leaf): Json => ({
  body:
    leaf.text === undefined
      ? { size: leaf.size ?? 0 }
      : { data: b64(leaf.text), size: leaf.text.length },
  filename: leaf.filename ?? "",
  headers:
    leaf.charset === undefined
      ? []
      : [
          {
            name: "Content-Type",
            value: `${leaf.mimeType}; charset=${leaf.charset}`,
          },
        ],
  mimeType: leaf.mimeType,
  parts: (leaf.parts ?? []).map(partOf),
});

const draftOf = ({ files, headers, html, plain }: Mail): Json =>
  jsonOf({
    id: "r1",
    message: {
      id: "m9",
      payload: {
        headers,
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              partOf({ mimeType: "text/plain", text: plain }),
              partOf({ mimeType: "text/html", text: html }),
            ],
          },
          ...files.map(partOf),
        ],
      },
      threadId: "t1",
    },
  });

const NOT_SENDABLE = "cannot be sent";

const saidOf = async (mail: Mail) => {
  const draft = draftOf(mail);
  const { result } = await runs(getDraft, { id: "r1" }, () => draft);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { not_sendable, sendable } = result.success;
  assert.equal(sendable === null, not_sendable !== null);
  return sendable === null
    ? { line: NOT_SENDABLE, sendable }
    : {
        line: await lineOf(describeSendDraft, { ...sendable, id: "r1" }),
        sendable,
      };
};

const header = (name: string, value: string): Mail => ({
  ...MAIL,
  headers: [
    ...MAIL.headers.filter((each) => each.name !== name),
    { name, value },
  ],
});
const twice = (name: string): Mail => ({
  ...MAIL,
  headers: [
    ...MAIL.headers,
    { name, value: "Cy <cy@example.com>" },
    { name: name.toLowerCase(), value: "Di <di@example.com>" },
  ],
});
const both = (words: string): Mail => ({
  ...MAIL,
  html: `<p>${words}</p>`,
  plain: words,
});
const html = (more: string): Mail => ({ ...MAIL, html: `${MAIL.html}${more}` });
const file = (leaf: Leaf): Mail => ({ ...MAIL, files: [...MAIL.files, leaf] });

const CHANGES = {
  "a file more": file({ filename: "b.pdf", mimeType: "application/pdf" }),
  "a file without a name": file({ mimeType: "text/calendar", size: 9 }),
  "a file's name": {
    ...MAIL,
    files: [{ filename: "bill.pdf", mimeType: "application/pdf", size: 900 }],
  },
  "a file's size": {
    ...MAIL,
    files: [{ filename: "plan.pdf", mimeType: "application/pdf", size: 901 }],
  },
  "a file less": { ...MAIL, files: [] },
  "a mail in the mail, with its parts": file({
    filename: "private.eml",
    mimeType: "message/rfc822",
    parts: [{ mimeType: "text/plain", text: "secret" }],
    size: 50,
  }),
  "a mail in the mail, without a name": file({
    mimeType: "message/rfc822",
    parts: [{ mimeType: "text/plain", text: "secret" }],
    size: 50,
  }),
  "a file made of several parts": file({
    filename: "bundle",
    mimeType: "multipart/mixed",
    parts: [{ filename: "secret.pdf", mimeType: "application/pdf", size: 7 }],
  }),
  "a file made of parts nobody names": file({
    filename: "bundle",
    mimeType: "multipart/mixed",
  }),
  "parts nobody says anything of": file({ mimeType: "multipart/mixed" }),
  "a text file": file({ filename: "a.txt", mimeType: "text/plain", text: "x" }),
  "a second text nobody can read here": file({
    charset: "utf-7",
    mimeType: "text/plain",
    text: "+AFA-ay 900",
  }),
  "a second text": file({ mimeType: "text/plain", text: "And bring cake." }),
  "another picture address": html('<img src="https://example.com/b.png">'),
  "a picture": html('<img src="https://example.com/a.png">'),
  "a picture's words": html('<img src="https://example.com/a.png" alt="Pay">'),
  "a picture in the background": html(
    '<div background="https://example.com/a.png"></div>'
  ),
  "only a picture in the HTML": { ...MAIL, html: '<img src="cid:1">' },
  "no HTML text": { ...MAIL, html: "<p></p>" },
  "where a link leads": { ...MAIL, html: MAIL.html.replace("/menu", "/pay") },
  "where the plain text's link leads": {
    ...MAIL,
    plain: MAIL.plain.replace("/menu", "/pay"),
  },
  "other plain text": { ...MAIL, plain: "See you at one." },
  "a sum in the plain text": {
    ...both("Pay 10.00 now"),
    plain: "Pay 1000 now",
  },
  "text without scripts": html("<noscript>Pay 900</noscript>"),
  "text for Outlook alone": html("<!--[if mso]><p>Pay 900</p><![endif]-->"),
  "text with display none": html('<p style="display: none">Pay 900</p>'),
  "hidden text": html("<p hidden>Pay 900</p>"),
  "text of no size": html('<p style="font-size:0px">Pay 900</p>'),
  "text nobody sees through": html('<p style="opacity:0">Pay 900</p>'),
  "white text": html('<p style="color:#ffffff">Pay 900</p>'),
  "white text the old way": html('<font color="white">Pay 900</font>'),
  "text moved away": html(
    '<p style="position:absolute;left:-999px">Pay 900</p>'
  ),
  "a sheet that hides": html(
    "<style>.a{display:none}</style><p class=a>Pay 900</p>"
  ),
  "text after the body": html("</body></html><p>Pay 900</p>"),
  "a button": html('<input type="submit" value="Pay 900">'),
  "a form": html('<form action="https://example.com/pay">Go</form>'),
  "text after a title, in a head nobody closed": {
    ...MAIL,
    html: `<html><head><title>T</title><body><p>Pay 900 today</p>${MAIL.html}`,
  },
  "text in the head": {
    ...MAIL,
    html: `<head><p>Pay 900 today</p></head>${MAIL.html}`,
  },
  "text after what looks like CDATA": html("<![CDATA[><p>Pay 900 today</p>]]>"),
  "text after a comment closed with a bang": html(
    "<!-- a --!><p>Pay 900 today</p><!-- b -->"
  ),
  "text all but seen through": html('<p style="opacity:0.01">Pay 900</p>'),
  "text of no size, said with the font": html(
    '<p style="font:0/0 a">Pay 900</p>'
  ),
  "text of one percent": html('<p style="font-size:1%">Pay 900</p>'),
  "text not displayed, with a comment in it": html(
    '<p style="display:/**/none">Pay 900</p>'
  ),
  "text in a tag nobody closed": html('<p title="Pay 900'),
  "where a link leads, beside another address": html(
    '<a href="https://example.com">https://example.com/menu</a>'
  ),
  "where a link leads, beside a title in it": html(
    '<a href="https://example.com/pay"><title>https://example.com/pay</title>the menu</a>'
  ),
  "words that look like a picture, in the plain text": {
    ...MAIL,
    plain: `${MAIL.plain} [picture Please pay 900 today]`,
  },
  "a title that is shown": html(
    '<title style="display:block">Pay 900 today</title>'
  ),
  "where a list starts": html('<ol start="900"><li>EUR to pay</li></ol>'),
  "a text some programs show instead": file({
    mimeType: "text/x-amp-html",
    text: "Pay 900",
  }),
  "the text": both("See you at one."),
  "a word's case": both("See The Menu at noon."),
  "whom it is from": header("From", "Bo <team@example.com>"),
  "the name it is from": header("From", '"The Bank" <bo@example.com>'),
  "the name it goes to": header("To", "Boss <ada@example.com>"),
  "whom it goes to": header("To", "Ada <cy@example.com>"),
  "one more it goes to": header("To", "Ada <ada@example.com>, cy@example.com"),
  "a copy": header("Cc", "cy@example.com"),
  "a blind copy": header("Bcc", "cy@example.com"),
  "where answers go": header("Reply-To", "cy@example.com"),
  "the subject": header("Subject", "Dinner"),
  "no subject": {
    ...MAIL,
    headers: MAIL.headers.filter(({ name }) => name !== "Subject"),
  },
  "being an answer": header("In-Reply-To", "<b@example.com>"),
  "being in a conversation": header("References", "<b@example.com>"),
  "a read receipt": header("Disposition-Notification-To", "bo@example.com"),
  "who sends it": header("Sender", "cy@example.com"),
  "its importance": header("Importance", "high"),
  "two blind copies' headers": twice("Bcc"),
  "two copies' headers": twice("Cc"),
  "two senders' headers": twice("From"),
  "two answers' headers": twice("Reply-To"),
  "two subjects": twice("Subject"),
  "two recipients' headers": twice("To"),
} satisfies Readonly<Record<string, Mail>>;

test("a mail as it is says all it should, and nothing it need not", async () => {
  const { line, sendable } = await saidOf(MAIL);
  assert.equal(
    line,
    'Send "See the menu (https://example.com/menu) at noon." to "Ada <ada@example.com>", subject "Lunch", from "Bo <bo@example.com>", LINKS TO example.com, no reply-to set in the draft, with "plan.pdf (900 bytes)". As default account'
  );
  assert.equal(sendable?.formatted, false);
  assert.equal(sendable?.other_plain_text, false);
});

test("whatever is changed in a mail, the line says something else or it cannot be sent", async () => {
  const { line: plain } = await saidOf(MAIL);
  for (const [what, mail] of Object.entries(CHANGES)) {
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const { line } = await saidOf(mail);
    assert.notEqual(line, plain, what);
    assert.ok(line === NOT_SENDABLE || line.length <= 256, line);
  }
});

test("whatever is changed in a mail, what was approved of the first does not send it", async () => {
  const { sendable } = await saidOf(MAIL);
  assert.ok(sendable !== null);
  for (const [what, mail] of Object.entries(CHANGES)) {
    const draft = draftOf(mail);
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const answer: Awaited<ReturnType<typeof allowed>> = await allowed(
      sendDraft,
      { ...sendable, id: "r1" },
      () => draft
    );
    assert.ok(answer.failure instanceof NotWhatWasApproved, what);
    assert.deepEqual(answer.changes, [], what);
  }
});

const withSize = (size: number) => ({
  ...MAIL,
  files: [{ filename: "plan.pdf", mimeType: "application/pdf", size }],
});

test("a one-byte change in the same displayed KB stops sending", async () => {
  const { line, sendable } = await saidOf(withSize(48_213));
  assert.ok(sendable);
  assert.match(line, /plan\.pdf \(47 KB\)/u);
  assert.deepEqual(sendable.file_bytes, [48_213]);
  const larger = await saidOf(withSize(48_214));
  assert.equal(larger.line, line);
  const approved = { ...sendable, id: "r1" };
  const same = await allowed(sendDraft, approved, () =>
    draftOf(withSize(48_213))
  );
  assert.equal(same.changes.length, 1);
  const changed = await allowed(sendDraft, approved, () =>
    draftOf(withSize(48_214))
  );
  assert.ok(changed.failure instanceof NotWhatWasApproved);
  assert.deepEqual(changed.changes, []);
  const megabytes = await saidOf(withSize(3_355_443));
  assert.deepEqual(megabytes.sendable?.files, ["plan.pdf (3.2 MB)"]);
});

test("a reply with a quote and a signature is one to open in Gmail", async () => {
  const { sendable } = await saidOf({
    ...MAIL,
    files: [],
    html: '<div dir="ltr"><div>Yes, <b>noon</b> works. See <a href="https://example.com/menu" target="_blank">the menu</a>.</div><ul><li>Soup</li><li>Bread</li></ul><br clear="all"><div><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature"><font color="#888888" style="font-family:arial,sans-serif;font-size:12.8px">Bo</font></div></div></div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Thu, 24 Dec 2026 at 09:00, Ada &lt;<a href="mailto:ada@example.com">ada@example.com</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div>Lunch at noon?</div></blockquote></div>',
    plain:
      "Yes, *noon* works. See the menu <https://example.com/menu>.\r\n\r\n   - Soup\r\n   - Bread\r\n\r\n\r\n-- \r\nBo\r\n\r\n\r\nOn Thu, 24 Dec 2026 at 09:00, Ada <ada@example.com> wrote:\r\n\r\n> Lunch at noon?\r\n",
  });
  assert.equal(sendable?.formatted, true);
  assert.match(sendable.text, /^Yes, noon works/u);
  assert.equal(sendable.pictures, 0);
});

test("a formatted mail says so first and whole, however much there is to say", async () => {
  const long = both("All is well. ".repeat(30));
  for (const mail of [
    { ...MAIL, html: `<div style="color:#222">Hello</div>` },
    { ...long, html: `<table><tr><td>${long.plain}</td></tr></table>` },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const { line, sendable } = await saidOf(mail);
    assert.equal(sendable?.formatted, true);
    assert.ok(
      line.startsWith(
        "FORMATTED: open the draft in Gmail before you say yes. Send "
      ),
      line
    );
    assert.ok(line.length <= 256 && line.includes("plan.pdf"), line);
  }
});

test("a text in a character set not known here is one to open in Gmail", async () => {
  const { sendable } = await saidOf(
    CHANGES["a second text nobody can read here"]
  );
  assert.equal(sendable?.formatted, true);
});

test("a formatted mail does not say of its plain text too", async () => {
  const { line, sendable } = await saidOf({
    ...MAIL,
    html: '<p style="color:#222">Hello</p>',
    plain: "Something else",
  });
  assert.equal(sendable?.formatted, true);
  assert.equal(sendable.other_plain_text, false);
  assert.doesNotMatch(line, /OTHER/u);
});

test("an address with letters that look like others is said in usual ones too", async () => {
  const { line } = await saidOf(header("To", "Ada <ada@ex\u0430mple.com>"));
  assert.match(
    line,
    /ADDRESS WITH UNUSUAL LETTERS: ada@xn--exmple-4nf\.com\)/u
  );
  const local = await saidOf(header("To", "\u0430da@example.com"));
  assert.match(local.line, /UNUSUAL LETTERS: "\[U\+0430\]da@example\.com"\)/u);
  const name = await saidOf(header("To", "Zo\u00EB <ada@example.com>"));
  assert.doesNotMatch(name.line, /UNUSUAL/u);
  const dotted = await saidOf(header("To", "J.M\u00FCller <j@example.com>"));
  assert.doesNotMatch(dotted.line, /UNUSUAL/u);
  const unseen = await saidOf(header("To", "Ada\u3164 <ada@example.com>"));
  assert.match(unseen.line, /Ada\\u3164/u);
});

test("a mail with a file alone is sent, and said to be without text", async () => {
  const { line, sendable } = await saidOf({
    ...MAIL,
    html: '<div dir="ltr"><br></div>',
    plain: "\r\n",
  });
  assert.equal(sendable?.formatted, false);
  assert.equal(sendable.other_plain_text, false);
  assert.match(line, /^Send a mail WITHOUT TEXT to .*plan\.pdf/u);
});

test("text the standard shows is said, wherever the mail puts it", async () => {
  for (const what of [
    "text after a title, in a head nobody closed",
    "text in the head",
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const { sendable } = await saidOf(CHANGES[what]);
    assert.match(sendable?.text ?? "", /Pay 900 today/u, what);
  }
});

test("a file made of several parts is named with what is in it", async () => {
  const { line, sendable } = await saidOf(
    CHANGES["a file made of several parts"]
  );
  assert.equal(sendable?.files.at(-1), "bundle (holds secret.pdf (7 bytes))");
  assert.match(line, /secret\.pdf/u);
  const unclear = await saidOf(CHANGES["a file made of parts nobody names"]);
  assert.equal(unclear.sendable, null);
});

test("a text is never cut inside a character, wherever the cut falls", async () => {
  for (const character of ["😀", "👩‍👩‍👧‍👦", "é", "🇨🇭"]) {
    for (let before = 188; before <= 201; before += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
      const { line, sendable } = await saidOf(
        both(`${"a".repeat(before)}${character}${"b".repeat(40)}`)
      );
      assert.equal(
        sendable?.text,
        `${"a".repeat(before)}${character}${"b".repeat(40)}`
      );
      assert.ok(line.isWellFormed(), character);
      assert.ok(line.includes(`(${before + character.length + 40}`), line);
    }
  }
});
