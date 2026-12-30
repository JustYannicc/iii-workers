// A new text takes a signature, a quoted mail, a link or a picture out of a draft only on the person's
// yes, whether the draft is HTML or plain lines and whichever way the new text is given. One that is
// taken over, written a little differently, asks nobody, and neither does an ordinary rewrite.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import { goneWith } from "../src/content-goes.ts";
import {
  createDraft,
  describeUpdateAnyDraft,
  FormattingGoes,
  NotHandedBack,
  NotWhatWasApproved,
  updateAnyDraft,
  updateDraft,
} from "../src/contracts.ts";
import { treeOf } from "../src/mime-tree.ts";
import { allowed, denied, lineOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import {
  draftOf,
  gmailWith,
  goingOf,
  leaves,
  lines,
  multi,
  PDF,
  PLAIN,
  Put,
} from "./written-drafts.ts";

type Text = Pick<typeof updateDraft.input.Type, "body" | "html">;

/** A text as its bytes, one character for each, as the draft in the stand-in is written. */
const bytesOf = (text: string) => Buffer.from(text).toString("latin1");
const textPart = (...text: readonly string[]) =>
  bytesOf(lines("Content-Type: text/plain; charset=UTF-8", "", ...text));
const plain = (...text: readonly string[]) => draftOf(textPart(...text));
const htmlPart = (inner: string) =>
  bytesOf(lines("Content-Type: text/html; charset=UTF-8", "", inner));
const html = (inner: string) =>
  draftOf(multi("alternative", "alt", PLAIN, htmlPart(inner)));

const updated = async (raw: string, text: Text) =>
  await runs(updateDraft, { ...text, id: "r1" }, gmailWith(raw));

const refuses = async (raw: string, text: Text, goes: readonly string[]) => {
  const { changes, failure } = await updated(raw, text);
  const said = `${JSON.stringify(text)} for ${raw}: ${String(failure)}`;
  assert.ok(failure instanceof FormattingGoes, said);
  assert.deepEqual(failure.goes, goes, said);
  assert.match(
    failure.message,
    /Nothing was changed.*gmail::drafts::update-any/u
  );
  assert.deepEqual(changes, []);
};
const passes = async (raw: string, text: Text) => {
  const { changes, failure } = await updated(raw, text);
  assert.equal(failure, undefined, `${JSON.stringify(text)} for ${raw}`);
  assert.equal(changes.length, 1);
};

const SIGNATURE = ["-- ", "Bo Example", "https://example.com/bo"];
const QUOTE = [
  "On Mon, 21 Dec 2026 at 08:00, Ada <ada@example.com> wrote:",
  "> Shall we meet on Monday?",
  "> Ada",
];

const PLAIN_LOSING: readonly (readonly [
  readonly string[],
  readonly string[],
])[] = [
  [["Hi", "", ...SIGNATURE], ["a signature"]],
  // Some programs take the blank after the hyphens away.
  [["Hi", "--", "Bo"], ["a signature"]],
  [["Hi", "", ...QUOTE], ["a quoted mail"]],
  [["Hi", "", "> Shall we meet?"], ["a quoted mail"]],
  [
    ["Hi", "", "Am 21.12.2026 um 08:00 schrieb Ada:", "", "> 5 oder 6?"],
    ["a quoted mail"],
  ],
  [
    ["Hi", ...SIGNATURE, "", ...QUOTE],
    ["a signature", "a quoted mail"],
  ],
  [["The plan is at https://example.com/plan."], ["a link"]],
  [["See www.example.com, or example.org/a (or example.com)"], ["3 links"]],
  [["Write to ada@example.com"], ["a link"]],
  [
    [
      "Hi",
      "",
      "-----Original Message-----",
      "From: Ada",
      "Subject: Plans",
      "",
      "Monday?",
    ],
    ["a quoted mail"],
  ],
  [
    [
      "Hi",
      "",
      "Von: Ada",
      "Gesendet: Montag",
      "An: Bo",
      "Betreff: Pl\u00E4ne",
      "",
      "Montag?",
    ],
    ["a quoted mail"],
  ],
  [["Hi", "", "Begin forwarded message:", "", "Monday?"], ["a quoted mail"]],
  // Quoted without any mark, by who wrote it and when.
  [
    ["Hi", "", "On Mon, 21 Dec 2026 at 08:00, Ada wrote:", "Monday?"],
    ["a quoted mail"],
  ],
  [
    ["Hi", "", "Am 21.12.2026 um 08:00", "schrieb Ada:", "", "Montag?"],
    ["a quoted mail"],
  ],
];

test("a new text for plain lines is refused where a signature, a quoted mail or a link would go", async () => {
  for (const [text, goes] of PLAIN_LOSING) {
    const raw = plain(...text);
    for (const next of [
      { body: "New" },
      { html: "<p>New</p>" },
      { body: text.join("\n"), html: "<p>New</p>" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      await refuses(raw, next, goes);
    }
    // As it was, it stays.
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await passes(raw, { body: `New\n${text.join("\n")}` });
  }
});

/** The same lines in the ways a program or a person writes them. */
const PLAIN_KEPT: readonly (readonly [readonly string[], Text])[] = [
  [
    ["Hi", ...SIGNATURE],
    { body: "New\r\n--\r\n Bo  Example\r\nexample.com/bo/" },
  ],
  [["Hi", ...SIGNATURE], { body: "New\n\nBo Example\nhttp://example.com/bo" }],
  [
    ["Hi", ...SIGNATURE],
    {
      html: '<p>New</p><p class="x">Bo&nbsp;Example<br><a href="https://example.com/bo">example.com/bo</a></p>',
    },
  ],
  [
    ["Hi", ...QUOTE],
    { body: `New\n\n${QUOTE.join("\n").replaceAll("> ", ">")}` },
  ],
  // Broken elsewhere, and answered line by line.
  [
    ["Hi", ...QUOTE],
    {
      body: "New\nOn Mon, 21 Dec 2026 at 08:00, Ada\n<ada@example.com> wrote:\n> Shall we meet\n> on Monday?\nYes!\n> Ada",
    },
  ],
  [
    ["Hi", ...QUOTE],
    {
      html: '<p>New</p><div class="gmail_quote"><div>On Mon, 21 Dec 2026 at 08:00, Ada &lt;<a href="mailto:ada@example.com">ada@example.com</a>&gt; wrote:</div><blockquote>Shall we meet on Monday?<br>Ada</blockquote></div>',
    },
  ],
  // Only the answers between the quoted lines change.
  [
    ["Hi", ...QUOTE.slice(0, 2), "Yes", "> Ada", "Bye"],
    { body: [...QUOTE.slice(0, 2), "No", "> Ada"].join("\n") },
  ],
  [
    ["The plan is at https://example.com/plan."],
    { body: "Look at (example.com/plan), please" },
  ],
  [
    ["The plan is at example.com/plan"],
    {
      html: '<p>The <a class="x" href="https://EXAMPLE.com/plan/">plan</a></p>',
    },
  ],
  [
    ["Write to ada@example.com"],
    { html: '<a href="mailto:Ada@example.com">Ada</a>' },
  ],
];

test("what a new text for plain lines takes over stays, though it is written differently", async () => {
  for (const [text, next] of PLAIN_KEPT) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await passes(plain(...text), next);
  }
});

const ORDINARY: readonly (readonly string[])[] = [
  ["Half a tho"],
  [
    "Hi Ada,",
    "",
    "shall we meet on Monday at 10:30 and/or on Tuesday?",
    "",
    "Best,",
    "Bo",
  ],
  ["We need", "> 5 people", "and rooms with", "", "> 20 m2 each"],
  ["The rule:", "> 5 CHF is too much"],
  ["a > b, a -> b and x >> 2"],
  ["Agenda", "-------", "1. Plans", "-- not a signature --", "---", "- Bills"],
  ["----- Agenda -----", "Date: Monday", "Time: 10:00", "Place: Lisbon"],
  ["From: Lisbon", "To: Berlin", "Date: Monday"],
  [
    "The file plan.pdf, e.g. as in Node.js, z.B. am 24.12.2026/25.12.2026, 12.50 CHF.",
  ],
  ["Bitte bis morgen.Danke", "Ada wrote: she comes", "@ada knows"],
  ["On the board somebody wrote:", "Buy milk"],
  ["On Monday at 10:00 we meet:", "Ada, Bo"],
];

test("an ordinary rewrite of plain lines asks nobody", async () => {
  for (const text of ORDINARY) {
    for (const next of [
      { body: "Something else" },
      { html: "<p>Something <b>else</b></p>" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      await passes(plain(...text), next);
      // The same as Gmail writes it: lines of HTML.
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      await passes(
        html(
          text
            .map(
              (line) => `<div>${line.replaceAll(">", "&gt;") || "<br>"}</div>`
            )
            .join("")
        ),
        next
      );
    }
  }
});

const SIGNED =
  '<div>Hi</div><div class="gmail_signature"><b>Bo</b><br><a href="https://example.com/bo">My page</a></div>';
const QUOTED =
  '<div class="gmail_quote"><div class="gmail_attr">On Monday Ada wrote:</div><blockquote style="margin:0">Shall we <i>meet</i>?<br>Ada</blockquote></div>';
const LINKED =
  '<p>See <a href="https://example.com/plan?a=1&amp;b=2">the plan</a></p>';
const SHOWN = '<p>Hi</p><img src="https://example.com/a.png" width="20">';
const OUTLOOK =
  '<div>Hi</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg">From: Ada</div><div>Shall we meet?</div>';

const HTML_LOSING: readonly (readonly [string, string, readonly string[]])[] = [
  [SIGNED, "<p>New</p>", ["a signature"]],
  [SIGNED, "<p>New</p><p>Bob</p>", ["a signature"]],
  // Its words alone are not all there is to it.
  [SIGNED, "<p>New</p><p>Bo<br>My page</p>", ["a link"]],
  [`<div>Hi</div>${QUOTED}`, "<p>New</p>", ["a quoted mail"]],
  [
    `<div>Hi</div>${QUOTED}`,
    "<p>New</p><div class=gmail_quote>On Monday Ada wrote:</div>",
    ["a quoted mail"],
  ],
  [
    OUTLOOK,
    '<p>New</p><div id="divRplyFwdMsg">From: Ada</div>',
    ["a quoted mail"],
  ],
  [
    "<p>Hi</p><blockquote>Shall we meet?</blockquote>",
    "<p>New</p>",
    ["an indented text"],
  ],
  [LINKED, "<p>See the plan</p>", ["a link"]],
  [LINKED, '<a href="https://example.com/plan?a=1">the plan</a>', ["a link"]],
  [
    '<p>Hi, see <a href="https://example.com/a">https://example.com/a</a></p>',
    "<p>New</p>",
    ["a link"],
  ],
  ["<div>Hi</div><div>-- </div><div>Bo</div>", "<p>New</p>", ["a signature"]],
  [
    "<div>Hi</div><div>&gt; Shall we meet?</div>",
    "<p>New</p>",
    ["a quoted mail"],
  ],
  ["<pre>Hi\n-- \nBo</pre>", "<p>New</p>", ["a signature"]],
  [
    '<div style="white-space: pre-wrap">Hi\n&gt; Monday?</div>',
    "<p>New</p>",
    ["a quoted mail"],
  ],
  [SHOWN, "<p>Hi</p>", ["a picture"]],
  [
    '<p>Hi</p><img src="data:image/png;base64,iVBORw0KGgo=">',
    "<p>Hi</p>",
    ["a picture"],
  ],
  ["<p>Hi</p><svg></svg>", "<p>Hi</p>", ["a picture"]],
  // A signature that is also a line of the text is there twice.
  [
    '<div>Thanks,</div><div>Bo</div><div class="gmail_signature">Bo</div>',
    "<div>Thank you,</div><div>Bo</div>",
    ["a signature"],
  ],
  [
    `${SIGNED}${QUOTED}${LINKED}<a href="https://example.com/b">b</a>${SHOWN}`,
    "<p>New</p>",
    ["a signature", "a quoted mail", "2 links", "a picture"],
  ],
];

test("a new HTML is refused where a signature, a quoted mail, a link or a picture would go", async () => {
  for (const [before, next, goes] of HTML_LOSING) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await refuses(html(before), { html: next }, goes);
    // The text beside it does not make up for that.
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await refuses(
      html(before),
      { body: "On Monday Ada wrote:\nShall we meet?", html: next },
      goes
    );
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await passes(html(before.replaceAll(/<svg.*svg>/gu, "")), {
      html: `<p>New</p>${before.replaceAll(/<svg.*svg>/gu, "")}`,
    });
  }
});

const HTML_KEPT: readonly (readonly [string, string])[] = [
  [
    SIGNED,
    '<p>New</p><table data-smartmail="gmail_signature"><tr><td> Bo </td></tr><tr><td><a target="_blank" href="http://example.com/bo/">My  page</a></td></tr></table>',
  ],
  [SIGNED, '<p>New</p><p>Bo</p><p><a href="//example.com/bo">My page</a></p>'],
  [
    '<div class="gmail_signature"><a href="https://example.com/">https://example.com</a></div>',
    '<div>New</div><div><a href="https://example.com">example.com</a></div>',
  ],
  // The signature first, then the new text, and the quote without its marks.
  [
    `${SIGNED}${QUOTED}`,
    '<div>Bo<br><a href="https://example.com/bo">My page</a></div><p>New</p><p>On Monday Ada wrote:</p><p>Shall we meet?</p><p>Yes.</p><p>Ada</p>',
  ],
  [OUTLOOK, "<p>New</p><p>From: Ada</p><p>Shall we meet?</p>"],
  [LINKED, '<a rel="x" href=" https://example.com/plan?a=1&b=2 ">Here</a>'],
  [LINKED, "<p>https://example.com/plan?a=1&amp;b=2</p>"],
  [SHOWN, '<img alt="A" src="https://example.com/a.png">'],
  // How it looks is for the caller to say.
  [
    '<div style="color:red" dir="rtl"><h1>Hi</h1><b>all</b><ul><li>One</li></ul><table><tr><td>Two</td></tr></table><hr></div>',
    "<p>New</p>",
  ],
];

test("what a new HTML takes over stays, though it is written differently, and looks are the caller's", async () => {
  for (const [before, next] of HTML_KEPT) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await passes(html(before), { html: next });
  }
});

test("a new text alone in place of lines of HTML keeps their links, and is refused where it does not", async () => {
  const before =
    '<div dir="ltr">Hi, see <a href="https://example.com/a">https://example.com/a</a></div>';
  await passes(html(before), { body: "New: https://example.com/a" });
  await refuses(html(before), { body: "New" }, ["a link"]);
  // Counted once, whatever it is counted by.
  await refuses(
    html(`${before}<a href="https://example.com/a">here</a>`),
    { body: "New" },
    ["a link"]
  );
  await refuses(
    html(`${before}${SIGNED}<div>-- </div><div>Bo</div>`),
    { body: "New" },
    ["2 signatures", "a link"]
  );
});

test("plain lines beside an HTML count, those that only say it again do not", async () => {
  const mixed = draftOf(
    multi(
      "mixed",
      "mix",
      textPart("Hi", ...SIGNATURE),
      htmlPart("<p>Hi</p>"),
      PDF
    )
  );
  await refuses(mixed, { html: "<p>New</p>" }, ["a signature"]);
  const said = draftOf(
    multi(
      "alternative",
      "alt",
      textPart(
        "*Hi*",
        "",
        "Bo",
        "My page <https://example.com/bo>",
        "https://example.com/old"
      ),
      htmlPart(SIGNED)
    )
  );
  await passes(said, { html: SIGNED });
});

const readMail = Schema.decodeUnknownSync(
  Schema.Struct({ message: Schema.Struct({ raw: Schema.String }) })
);

test("a mail this worker forwarded in a draft is known again", async () => {
  for (const text of [{ body: "See below" }, { html: "<p>See below</p>" }]) {
    const forward = {
      ...text,
      forward_message_id: "m1",
      to: ["cy@example.com"],
    };
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const made = await runs(createDraft, forward, gmailWith(plain("Hi")));
    const raw = Buffer.from(
      readMail(made.changes[0]?.body).message.raw,
      "base64url"
    ).toString("latin1");
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await refuses(raw, { body: "New" }, ["a quoted mail"]);
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    await refuses(raw, { html: "<p>New</p>" }, ["a quoted mail"]);
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const again = await runs(
      updateDraft,
      { body: "New", forward_message_id: "m1", id: "r1" },
      gmailWith(raw)
    );
    assert.equal(again.failure, undefined);
  }
  // An answer brings no quote of its own, so the draft's still has to be taken over.
  const { changes, failure } = await runs(
    updateDraft,
    { body: "New", id: "r1", reply_to_message_id: "m1" },
    gmailWith(plain("Hi", ...QUOTE))
  );
  assert.ok(failure instanceof FormattingGoes);
  assert.deepEqual(changes, []);
});

const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
/** Gmail's answer about the draft once somebody changed it: its message has another id. */
const renewed =
  (route: Route): Route =>
  (sent) =>
    readJson(JSON.stringify(route(sent)).replaceAll('"m9"', '"m10"'));

test("the person's yes takes it out, of exactly the draft they read about", async () => {
  for (const [raw, text, also] of [
    [plain("Hi", ...SIGNATURE, "", ...QUOTE), { body: "New" }, "text"],
    [html(`${SIGNED}${QUOTED}`), { html: "<p>New</p>" }, "text as HTML"],
  ] as const) {
    const gmail = gmailWith(raw);
    const change = { ...text, id: "r1" };
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { failure } = await runs(updateDraft, change, gmail);
    assert.ok(failure instanceof FormattingGoes);
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const asked = { ...change, ...(await goingOf(gmail, failure)) };
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      await lineOf(describeUpdateAnyDraft, asked),
      `Take out of the draft "Re: Plans" FOR GOOD: parts of its text ("a signature", "a quoted mail"). Also changed: ${also}. As default account`
    );
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const refused = await denied(updateAnyDraft, asked, gmail);
    assert.ok(refused.failure instanceof NeedsPersonApproval);
    assert.deepEqual(refused.sent, []);

    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const done = await allowed(updateAnyDraft, asked, gmail);
    assert.equal(done.failure, undefined);
    const { raw: sent } = Schema.decodeUnknownSync(Put)(
      done.changes[0]?.body
    ).message;
    const texts = leaves(
      treeOf(Buffer.from(sent, "base64url").toString("latin1"))
    ).map(({ body }) => Buffer.from(body, "base64").toString());
    assert.match(texts.join("\n"), /New/u);
    assert.doesNotMatch(texts.join("\n"), /Bo|Ada/u);

    const { drop_formatting: _, formatting_gone: __, ...unsaid } = asked;
    const late: Route = (request) =>
      (request.query?.format === "minimal" ? renewed(gmail) : gmail)(request);
    for (const [input, route, Failure] of [
      [
        { ...asked, formatting_gone: ["a signature"] },
        gmail,
        NotWhatWasApproved,
      ],
      [
        { ...unsaid, files_gone: ["a.pdf (5 bytes)"] },
        gmail,
        NotWhatWasApproved,
      ],
      [asked, renewed(gmail), NotWhatWasApproved],
      [asked, gmailWith(plain("Hi")), NotWhatWasApproved],
      [asked, late, NotHandedBack],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const other = await allowed(updateAnyDraft, input, route);
      assert.ok(other.failure instanceof Failure, String(other.failure));
      assert.deepEqual(other.changes, []);
    }
  }
});

test("content that takes too long to compare counts as going", () => {
  const a = "a".repeat(20_000);
  const old = `Hi\n-- \n${a}b`;
  const next = "a\n".repeat(20_000);
  assert.deepEqual(goneWith({ text: old }, { text: next }, true), [
    "a signature",
  ]);
  // Signs without end behind an address, and thousands of signatures, are read in one go.
  for (const text of [
    `https://example.com/${",".repeat(200_000)}x`,
    `https://example.com/${")".repeat(200_000)}`,
    `On ${"1".repeat(200_000)}`,
    "--\nBo\n".repeat(10_000),
  ]) {
    assert.deepEqual(goneWith({ text }, { text: `New\n${text}` }, true), []);
  }
  const deep = "<div>".repeat(600);
  assert.deepEqual(
    goneWith({ html: deep, text: "" }, { html: "<p>New</p>", text: "" }, false),
    ["other formatting"]
  );
});
