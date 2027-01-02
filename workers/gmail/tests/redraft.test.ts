// A change of a draft keeps what it does not name: Gmail here holds a draft as it is written and
// answers what a real one answers of it, so each change is read back from what it was sent.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import type { InlineCompose } from "../src/compose-contracts.ts";
import {
  AsksFirst,
  FormattingGoes,
  getDraft,
  NotKept,
  updateAnyDraft,
  updateDraft,
} from "../src/contracts.ts";
import { treeOf } from "../src/mime-tree.ts";
import type { Node } from "../src/mime-tree.ts";
import { allowed, runs } from "./approvals.ts";
import {
  ALTERNATIVE,
  draftOf,
  gmailWith,
  goingOf,
  HTML,
  leaves,
  lines,
  LINES,
  MAIL,
  multi,
  PDF,
  PICTURE,
  PLAIN,
  Put,
  typesOf,
  WITH_PICTURE,
} from "./written-drafts.ts";

type Change = typeof InlineCompose.Type;
const alone = async (content: string, input: Change) =>
  await runs(updateDraft, { ...input, id: "r1" }, gmailWith(draftOf(content)));
/** A change, by the function that asks the person where the other one leaves it to that. */
const change = async (content: string, input: Change) => {
  const gmail = gmailWith(draftOf(content));
  const first = await alone(content, input);
  const { failure } = first;
  if (!(failure instanceof AsksFirst || failure instanceof FormattingGoes)) {
    return first;
  }
  assert.deepEqual(first.changes, []);
  const named = await goingOf(gmail, failure);
  return await allowed(updateAnyDraft, { ...input, ...named, id: "r1" }, gmail);
};

/** What a change makes of a draft: its message taken apart, and its conversation. */
const changed = async (content: string, input: Change) => {
  const { changes, result } = await change(content, input);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { message } = Schema.decodeUnknownSync(Put)(changes[0]?.body);
  const tree = treeOf(Buffer.from(message.raw, "base64url").toString("latin1"));
  // Whoever gets the mail reads all of it: nothing of the old head is anywhere but in the new one.
  for (const { name, written: line } of OLD.fields) {
    assert.ok(
      name.startsWith("content-") || !tree.body.includes(line),
      `${name} in the content`
    );
  }
  return { before: result.success.before, thread: message.threadId, tree };
};
const written = (tree: Node, ...names: readonly string[]) =>
  names.map(
    (name) => tree.fields.find((field) => field.name === name)?.written
  );
const readOf = (part: Node | undefined) =>
  Buffer.from(part?.body ?? "", "base64").toString();

const KEPT = [
  "from",
  "to",
  "cc",
  "bcc",
  "reply-to",
  "in-reply-to",
  "references",
] as const;
const OLD = treeOf(draftOf(PLAIN));

test("a new subject leaves everything else as it was written, files and pictures included", async () => {
  for (const content of [
    PLAIN,
    ALTERNATIVE,
    WITH_PICTURE,
    multi("mixed", "mix", WITH_PICTURE, PDF, MAIL),
    multi("signed", "sig", PLAIN, PDF),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { thread, tree } = await changed(content, { subject: "Plans, new" });
    assert.deepEqual(written(tree, "subject"), ["Subject: Plans, new"]);
    assert.deepEqual(written(tree, ...KEPT), written(OLD, ...KEPT));
    assert.equal(tree.body, treeOf(draftOf(content)).body);
    assert.equal(thread, "t9");
    // Gmail writes these anew.
    assert.deepEqual(written(tree, "date", "message-id"), [
      undefined,
      undefined,
    ]);
    assert.equal(
      tree.fields.filter(({ name }) => name === "mime-version").length,
      1
    );
  }
});

test("another text keeps the files, the copies and the conversation", async () => {
  const { before, thread, tree } = await changed(
    multi("mixed", "mix", ALTERNATIVE, PDF, MAIL),
    { body: "A whole thought" }
  );
  assert.deepEqual(typesOf(tree), [
    "text/plain",
    "text/html",
    "application/pdf",
    "message/rfc822",
  ]);
  assert.deepEqual(
    leaves(tree)
      .slice(2)
      .map(({ source }) => source),
    [PDF, MAIL]
  );
  assert.deepEqual(
    written(tree, "subject", ...KEPT),
    written(OLD, "subject", ...KEPT)
  );
  assert.equal(thread, "t9");
  assert.equal(before.thread_id, "t9");
  assert.equal(before.files.length, 2);
  assert.equal(readOf(leaves(tree)[0]), "A whole thought");
  assert.equal(readOf(leaves(tree)[1]), '<div dir="ltr">A whole thought</div>');
});

const html = (inner: string) =>
  multi(
    "alternative",
    "alt",
    PLAIN,
    lines("Content-Type: text/html; charset=UTF-8", "", inner)
  );

test("a new text takes the place of plain lines, however Gmail wrote them, and none is made where there was none", async () => {
  for (const inner of [
    "<div>One</div><div><br></div><div>&nbsp;Two</div>",
    '<html><head><meta charset="utf-8"></head><body><p class="x">One<br>Two</p></body></html>',
    '<div dir="auto">Go to <a href="http://example.com/" target="_blank">example.com</a> or <a href="mailto:ada@example.com">ada@example.com</a></div>',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { tree } = await changed(html(inner), { body: "1 < 2\n\nSee  you" });
    assert.deepEqual(typesOf(tree), ["text/plain", "text/html"], inner);
    assert.equal(
      readOf(leaves(tree)[1]),
      '<div dir="ltr">1 &lt; 2<br><br>See&nbsp; you</div>'
    );
  }
  const { tree } = await changed(PLAIN, { body: "New" });
  assert.deepEqual(typesOf(tree), ["text/plain"]);
});

const LOSING = [
  [
    '<div>Hi</div><div class="gmail_signature"><b>Bo</b> <a href="https://example.com">site</a></div><div class="gmail_quote"><div class="gmail_attr">On Monday</div><blockquote class="gmail_quote"><ul><li>a</li></ul></blockquote></div><a href="https://example.com/a">here</a> <a href="https://example.org">example.com</a>',
    ["a signature", "a quoted mail", "2 links"],
  ],
  ["<p>Hi <b>all</b></p>", ["bold or other marked words"]],
  ["<ul><li>a</li></ul><ol><li>b</li></ol>", ["2 lists"]],
  ["<table><tr><td>a</td></tr></table>", ["a table"]],
  ['<div style="color:red">Hi</div>', ["fonts, colours or sizes"]],
  ['<div dir="rtl">Hi</div>', ["text from right to left"]],
  ['<blockquote type="cite">Hi</blockquote>', ["a quoted mail"]],
  ["<blockquote>Hi</blockquote>", ["an indented text"]],
  ["<div>Hi<!-- a note --></div>", ["other formatting"]],
  ["<div>Hi<hr></div>", ["other formatting"]],
  ['<div>Hi</div><div id="Signature">Bo</div>', ["a signature"]],
  [
    '<div>Hi</div><div class="protonmail_signature_block"><div class="protonmail_signature_block-user">Bo</div></div><div class="protonmail_quote">On Monday</div>',
    ["a signature", "a quoted mail"],
  ],
  [
    '<div>Hi</div><div id="appendonsend"></div><div id="divRplyFwdMsg">From: Ada</div>',
    ["2 quoted mails"],
  ],
  [
    '<body background="a.png"><div>Hi</div></body>',
    ["fonts, colours or sizes"],
  ],
  ['<div>Hi<img src="https://example.com/a.png"></div>', ["a picture"]],
] as const;

test("a new text alone is refused where it would take more than lines out, and names what", async () => {
  for (const [inner, goes] of LOSING) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { changes, failure } = await alone(html(inner), { body: "New" });
    assert.ok(failure instanceof FormattingGoes, `${inner} ${String(failure)}`);
    assert.deepEqual(failure.goes, goes, inner);
    assert.match(
      failure.message,
      /Nothing was changed.*html.*gmail::drafts::update-any/u
    );
    assert.deepEqual(changes, []);
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const dropped = await changed(html(inner), { body: "New" });
    assert.equal(readOf(leaves(dropped.tree)[1]), '<div dir="ltr">New</div>');
    assert.match(dropped.before.html ?? "", /Hi|<li>|<td>/u);
    // With its own HTML it is held to what is in the text, and another subject takes nothing out.
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await changed(html(inner), { body: "New", html: "<p>New</p>" });
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await changed(html(inner), { subject: "New" });
  }
});

test("a list given is all of that field, and an empty one takes it away", async () => {
  const { tree } = await changed(multi("mixed", "mix", ALTERNATIVE, PDF), {
    attachments: [],
    bcc: [],
    cc: ["fay@example.com"],
  });
  assert.deepEqual(written(tree, "bcc", "cc", "to"), [
    undefined,
    "Cc: fay@example.com",
    "To: Ada <ada@example.com>",
  ]);
  assert.deepEqual(typesOf(tree), ["text/plain", "text/html"]);
  const file = { data: "aGk=", filename: "b.txt", mime_type: "text/plain" };
  const other = await changed(multi("mixed", "mix", WITH_PICTURE, PDF), {
    attachments: [file],
  });
  // The picture is part of the text, which stays.
  assert.deepEqual(typesOf(other.tree), [
    "text/plain",
    "text/html",
    "image/png",
    "text/plain",
  ]);
  assert.match(leaves(other.tree)[3]?.source ?? "", /b\.txt/u);
});

test("a picture in the text stays where the new HTML shows it, and is refused where it would go", async () => {
  const content = multi("mixed", "mix", WITH_PICTURE, PDF);
  const { tree } = await changed(content, {
    html: '<p>Done</p><img src="cid:pic1">',
  });
  assert.deepEqual(typesOf(tree), [
    "text/plain",
    "text/html",
    "image/png",
    "application/pdf",
  ]);
  const { changes, failure } = await change(content, { html: "<p>Done</p>" });
  assert.ok(failure instanceof NotKept, String(failure));
  assert.deepEqual(failure.fields, ["attachments"]);
  assert.match(failure.message, /Nothing was changed/u);
  assert.deepEqual(changes, []);
  const left = await alone(content, { body: "Done" });
  assert.ok(left.failure instanceof FormattingGoes);
  assert.deepEqual(
    [left.failure.goes, left.failure.files],
    [["a picture"], [1]]
  );
  // The picture may go with the formatting; the file beside the text stays.
  const without = await changed(content, { body: "Done" });
  assert.deepEqual(typesOf(without.tree), [
    "text/plain",
    "text/html",
    "application/pdf",
  ]);
  // A picture the old HTML did not show either was in nobody's word.
  const hidden = await change(content.replace("cid:pic1", "cid:pic2"), {
    body: "Done",
  });
  assert.ok(hidden.failure instanceof NotKept);
});

const CALENDAR = lines(
  "Content-Type: text/calendar; method=REQUEST",
  "",
  "BEGIN:VCALENDAR"
);
const NAMED_TEXT = lines(
  'Content-Type: text/plain; name="a.txt"',
  "Content-Disposition: attachment",
  "",
  "Notes"
);
const SEALED = lines(
  'Content-Type: application/pkcs7-mime; smime-type=signed-data; name="smime.p7m"',
  "Content-Disposition: attachment",
  "",
  "MIIB"
);

test("a draft that is only a file keeps its head for itself", async () => {
  for (const file of [PDF, PICTURE, CALENDAR, NAMED_TEXT]) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { tree } = await changed(file, { body: "See this" });
    const [text, only, ...more] = leaves(tree);
    assert.equal(readOf(text), "See this");
    assert.equal(only?.source, file);
    assert.deepEqual(more, []);
    assert.deepEqual(written(tree, "bcc"), written(OLD, "bcc"));
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const without = await changed(file, { attachments: [] });
    assert.deepEqual(typesOf(without.tree), ["text/plain"]);
  }
  for (const [input, fields] of [
    [{ body: "x" }, ["attachments"]],
    [{ attachments: [] }, ["body or html"]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { changes, failure } = await change(SEALED, input);
    assert.ok(failure instanceof NotKept, String(failure));
    assert.deepEqual(failure.fields, fields);
    assert.deepEqual(changes, []);
  }
  const { tree } = await changed(SEALED, { subject: "New" });
  assert.equal(tree.body, treeOf(draftOf(SEALED)).body);
});

test("files given are all there are, wherever one stood before", async () => {
  const file = { data: "aGk=", filename: "b.txt", mime_type: "text/plain" };
  const apple = multi(
    "alternative",
    "alt",
    PLAIN,
    multi("mixed", "mix", LINES, PDF, LINES)
  );
  const related = multi(
    "alternative",
    "alt",
    PLAIN,
    multi("related", "rel", HTML, PICTURE, PDF)
  );
  const invited = multi("alternative", "alt", PLAIN, LINES, CALENDAR);
  for (const [content, left] of [
    [apple, ["text/plain", "text/html", "text/html"]],
    // The picture its HTML shows is part of the text.
    [related, ["text/plain", "text/html", "image/png"]],
    [invited, ["text/plain", "text/html"]],
    [
      multi("mixed", "out", apple, MAIL),
      ["text/plain", "text/html", "text/html"],
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const none = await changed(content, { attachments: [] });
    assert.deepEqual(typesOf(none.tree), left);
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const other = await changed(content, { attachments: [file] });
    assert.deepEqual(typesOf(other.tree), [...left, "text/plain"]);
    assert.match(leaves(other.tree).at(-1)?.source ?? "", /b\.txt/u);
  }
  // With a new HTML that shows the picture, it stays beside the files given.
  const { tree } = await changed(related, {
    attachments: [file],
    html: '<p>New</p><img src="cid:pic1">',
  });
  assert.deepEqual(typesOf(tree), [
    "text/plain",
    "text/html",
    "image/png",
    "text/plain",
  ]);
});

test("what cannot be taken apart or found again is refused by name", async () => {
  for (const [content, input, fields] of [
    [multi("signed", "sig", PLAIN, PDF), { body: "x" }, ["attachments"]],
    [multi("signed", "sig", PLAIN, PDF), { attachments: [] }, ["body or html"]],
    [
      multi("mixed", "mix", PLAIN, PDF).replace("--mix--", ""),
      { body: "x" },
      ["attachments"],
    ],
    [PLAIN, { forward_message_id: "m1" }, ["body or html"]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { changes, failure } = await change(content, input);
    assert.ok(failure instanceof NotKept, String(failure));
    assert.deepEqual(failure.fields, fields);
    assert.deepEqual(changes, []);
  }
  // Gmail says that there are blind copies, and its message as written does not.
  const hidden = gmailWith(
    draftOf(PLAIN).replace("Bcc: eve@example.com\r\n", "")
  );
  const { failure } = await runs(
    updateDraft,
    { id: "r1", subject: "x" },
    (sent) =>
      sent.query?.format === "raw"
        ? hidden(sent)
        : gmailWith(draftOf(PLAIN))(sent)
  );
  assert.ok(failure instanceof NotKept);
  assert.deepEqual(failure.fields, ["bcc"]);
});

test("a draft made a reply to another mail goes to its sender and conversation, blind copies kept", async () => {
  const { thread, tree } = await changed(PLAIN, { reply_to_message_id: "m1" });
  assert.equal(thread, "t5");
  assert.deepEqual(
    written(tree, "to", "subject", "in-reply-to", "references", "bcc", "from"),
    [
      "To: fay@example.com",
      "Subject: Re: News",
      "In-Reply-To: <b1@example.com>",
      "References: <b1@example.com>",
      "Bcc: eve@example.com",
      "From: Bo <team@example.com>",
    ]
  );
});

/** The HTML gmail::drafts::get gives of a draft. */
const htmlRead = async (content: string) => {
  const { result } = await runs(
    getDraft,
    { id: "r1" },
    gmailWith(draftOf(content))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { html: found, html_left_out } = result.success;
  return { found, html_left_out };
};

test("a draft read gives its HTML whole, to be changed and given back, or says that it is too long", async () => {
  const inner = '<div>Hi</div><div class="gmail_signature">Bo</div>';
  assert.deepEqual(await htmlRead(html(inner)), {
    found: inner,
    html_left_out: false,
  });
  assert.deepEqual(await htmlRead(PLAIN), {
    found: null,
    html_left_out: false,
  });
  assert.deepEqual(await htmlRead(html(`<p>${"a".repeat(1_000_000)}</p>`)), {
    found: null,
    html_left_out: true,
  });
});

const JPEG = PICTURE.replace("image/png", "image/jpeg").replace("pic1", "p@1");
test("a picture beside the text goes into the new HTML that shows it, when files are given too", async () => {
  const content = multi("mixed", "mix", HTML, PICTURE, JPEG, PDF);
  for (const attachments of [
    [],
    [{ data: "SGk=", filename: "b.txt", mime_type: "text/x-notes" }],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { tree } = await changed(content, {
      attachments,
      html: '<p>New</p><img src="cid:pic1"><img src="CID:p%401">',
    });
    assert.deepEqual(typesOf(tree), [
      "text/plain",
      "text/html",
      "image/png",
      "image/jpeg",
      ...attachments.map(({ mime_type }) => mime_type),
    ]);
  }
  // A draft that is that picture alone.
  const { tree } = await changed(PICTURE, {
    attachments: [],
    html: '<img src="cid:pic1">',
  });
  assert.deepEqual(typesOf(tree), ["text/plain", "text/html", "image/png"]);
  // One whose id only begins the same is not shown.
  const other = await changed(content, {
    attachments: [],
    html: '<img src="cid:pic10">',
  });
  assert.deepEqual(typesOf(other.tree), ["text/plain", "text/html"]);
});

/** Ways to show the picture of a Content-ID, as browsers and mail programs write them. */
const SHOWING = [
  ["pic1", '<img src="cid:pic1">'],
  ["pic1", "<img src=cid:pic1/>"],
  ["pic1", '<img src="CID:pic1">'],
  ["pic1", '<td style="background:url(&quot;cid:pic1&quot;)">'],
  ["pic1", '<td style="background:url(&#39;cid:pic1&#39;)">'],
  ["pic1", '<td style="background:url(&#x27;cid:pic1&#x27;)">'],
  ["pic1", '<td style="background:url(cid:pic1)">'],
  ["pic1", '<img srcset="cid:pic1, cid:pic2 2x">'],
  ["pic1@x.y", '<img src="cid:pic1&#64;x.y">'],
  ["pic1@x.y", '<img src="cid:pic1%40x.y">'],
  ["a&b", '<img src="cid:a&amp;b">'],
  ["logo(1)@x.y", '<img src="cid:logo(1)@x.y">'],
  ["logo(1)@x.y", '<img src="cid:logo%281%29@x.y">'],
  ["my logo", '<img src="cid:my logo">'],
  ["my logo", '<img src="cid:my%20logo">'],
  ["my%20logo@x.y", '<img src="cid:my%20logo@x.y">'],
] as const;
const HIDING = [
  ["pic1", '<img src="cid:pic10">'],
  ["pic1", '<img src="cid:pic1.png">'],
  ["pic1", '<img src="cid:pic1@x.y">'],
  ["pic1", "<p>pic1</p>"],
] as const;
const pictured = (id: string, markup: string) => {
  const formatted = lines(
    "Content-Type: text/html; charset=UTF-8",
    "",
    `<p>Hi</p>${markup}`
  );
  return multi(
    "alternative",
    "alt",
    PLAIN,
    multi("related", "rel", formatted, PICTURE.replace("pic1", id))
  );
};
test.each(SHOWING)(
  "a picture %s stays with new HTML or new files however it is shown: %s",
  async (id, markup) => {
    const content = pictured(id, markup);
    const formatted = `<p>New</p>${markup}`;
    for (const input of [
      { html: formatted },
      { attachments: [] },
      { attachments: [], html: formatted },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one change after the other.
      const { tree } = await changed(content, input);
      assert.deepEqual(
        typesOf(tree),
        ["text/plain", "text/html", "image/png"],
        JSON.stringify(input)
      );
    }
  }
);
test.each(HIDING)(
  "a picture %s is not shown by what only begins the same: %s",
  async (id, markup) => {
    const { tree } = await changed(pictured(id, markup), { attachments: [] });
    assert.deepEqual(typesOf(tree), ["text/plain", "text/html"]);
  }
);

const depthOf = (node: Node): number =>
  1 + Math.max(0, ...(node.parts ?? []).map(depthOf));
test("a draft does not grow deeper with each change of its files", async () => {
  let content = multi("mixed", "mix", PLAIN, PDF);
  for (let round = 0; round < 5; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const { tree } = await changed(content, {
      attachments: [
        {
          data: "SGk=",
          filename: `${round}.txt`,
          mime_type: "application/x-notes",
        },
      ],
    });
    assert.deepEqual(typesOf(tree), ["text/plain", "application/x-notes"]);
    assert.equal(depthOf(tree), 2);
    content = lines(
      ...tree.fields
        .filter(({ name }) => name.startsWith("content-"))
        .map((field) => field.written),
      "",
      tree.body
    );
  }
});
