// A signature, a quoted mail, links and the like leave a draft for good only once the person approved
// exactly that, and only while it is still what they read. A new text in place of plain lines asks
// nobody.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  describeUpdateAnyDraft,
  FieldNotTaken,
  FormattingGoes,
  NotHandedBack,
  NotWhatWasApproved,
  updateAnyDraft,
  updateDraft,
} from "../src/contracts.ts";
import { formattingIn } from "../src/formatting.ts";
import {
  allowed,
  denied,
  lineOf,
  linesOf,
  runs,
  untyped,
} from "./approvals.ts";
import type { Route } from "./approvals.ts";
import {
  draftOf,
  gmailWith,
  goingOf,
  lines,
  LINES,
  multi,
  PDF,
  PICTURE,
  PLAIN,
} from "./written-drafts.ts";

const SIGNED =
  '<div>Hi</div><div class="gmail_signature">Bo</div><a href="https://example.com/plan">the plan</a>';
const htmlPart = (inner: string) =>
  lines("Content-Type: text/html; charset=UTF-8", "", inner);
const formatted = (inner: string) =>
  draftOf(multi("alternative", "alt", PLAIN, htmlPart(inner)));
const PLANS = "Pl\u00E4ne.pdf (5 bytes)";
const SHOWN = "a.png (8 bytes)";
const FULL = draftOf(
  multi(
    "mixed",
    "mix",
    multi("related", "rel", htmlPart(`${SIGNED}<img src="cid:pic1">`), PICTURE),
    PDF
  )
);
const GOES = ["a signature", "a link"];

const READ = {
  body: "New",
  drop_formatting: true,
  files_gone: [],
  formatting_gone: GOES,
  id: "r1",
  message_id: "m9",
  pictures_gone: [],
  subject_now: "Re: Plans",
};

test("gmail::drafts::update refuses drop_formatting by its name, whatever the draft holds", async () => {
  for (const raw of [formatted(SIGNED), draftOf(LINES), draftOf(PLAIN), FULL]) {
    for (const drop_formatting of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const { changes, failure } = await runs(
        untyped(updateDraft),
        { body: "New", drop_formatting, id: "r1" },
        gmailWith(raw)
      );
      assert.ok(failure instanceof FieldNotTaken, "nobody was asked");
      assert.deepEqual(failure.fields, ["drop_formatting"]);
      assert.deepEqual(changes, []);
    }
  }
});

test("a new text that takes formatting out is left to the person's yes, and says what goes", async () => {
  const gmail = gmailWith(formatted(SIGNED));
  const { changes, failure } = await runs(
    updateDraft,
    { body: "New", id: "r1" },
    gmail
  );
  assert.ok(failure instanceof FormattingGoes, String(failure));
  assert.deepEqual([failure.goes, failure.files], [GOES, []]);
  assert.match(failure.message, /html too.*gmail::drafts::update-any/u);
  assert.deepEqual(changes, []);

  const asked = { body: "New", id: "r1", ...(await goingOf(gmail, failure)) };
  assert.deepEqual(asked, READ);
  for (const without of [
    await denied(updateAnyDraft, asked, gmail),
    await runs(updateAnyDraft, asked, gmail),
  ]) {
    assert.ok(without.failure instanceof NeedsPersonApproval);
    assert.deepEqual(without.sent, []);
  }
  const done = await allowed(updateAnyDraft, asked, gmail);
  assert.ok(done.result._tag === "Success", String(done.failure));
  assert.equal(done.changes.length, 1);
  assert.equal(done.result.success.before.html, SIGNED);
  assert.equal(
    await lineOf(describeUpdateAnyDraft, asked),
    'Take out of the draft "Re: Plans" FOR GOOD: its formatting ("a signature", "a link"). Also changed: text. As default account'
  );
});

test("files, pictures and formatting go in one call, which names them all", async () => {
  const gmail = gmailWith(FULL);
  const change = { attachments: [], body: "New", id: "r1" };
  const { changes, failure } = await runs(updateDraft, change, gmail);
  assert.ok(failure instanceof FormattingGoes, String(failure));
  assert.deepEqual(failure.files, [1, 2]);
  assert.match(failure.message, /its files number 1, 2\. Give html/u);
  assert.doesNotMatch(failure.message, /pdf|png/u);
  assert.deepEqual(changes, []);

  const asked = { ...change, ...(await goingOf(gmail, failure)) };
  const formatting_gone = ["a signature", "a link", "a picture"];
  assert.deepEqual(
    [asked.files_gone, asked.pictures_gone, asked.formatting_gone],
    [[PLANS], [SHOWN], formatting_gone]
  );
  assert.equal(
    await lineOf(describeUpdateAnyDraft, asked),
    `Take out of the draft "Re: Plans" FOR GOOD: "${PLANS}" and 1 picture in its text ("${SHOWN}") and its formatting ("a signature", "a link", "a picture"). Files then: none. Also changed: text. As default account`
  );
  const done = await allowed(updateAnyDraft, asked, gmail);
  assert.equal(done.failure, undefined);
  assert.equal(done.changes.length, 1);

  const { drop_formatting: _, formatting_gone: __, ...unsaid } = asked;
  for (const other of [
    { ...asked, files_gone: [] },
    { ...asked, pictures_gone: [] },
    { ...asked, formatting_gone: GOES },
    unsaid,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const less = await allowed(updateAnyDraft, other, gmail);
    assert.ok(less.failure instanceof NotWhatWasApproved, String(less.failure));
    assert.deepEqual(less.changes, []);
  }
});

/** One of each kind that formattingIn tells apart. */
const EACH = [
  '<div class="gmail_signature">Bo</div>',
  '<div class="gmail_quote">Ada wrote</div>',
  "<blockquote>Hi</blockquote>",
  '<a href="https://example.com/a">here</a>',
  '<img src="https://example.com/a.png">',
  "<ul><li>One</li></ul>",
  "<table><tr><td>One</td></tr></table>",
  "<b>Hi</b>",
  '<span style="color: red">Hi</span>',
  '<div dir="rtl">Hi</div>',
  "<hr>",
];
const LONG_FILE = `${"plan for the winter ".repeat(3)}.pdf (5 bytes)`;
const LONG_SUBJECT = "Plans for the winter ".repeat(20);

test("the line names every kind of formatting whole, beside a long name and a long subject", async () => {
  const kinds = EACH.map((inner) => formattingIn(`<div>Hi</div>${inner}`));
  assert.equal(new Set(kinds.flat()).size, 11);
  const many = formattingIn(EACH.slice(0, 5).join("").repeat(12));
  const all = [...kinds, kinds.flat().slice(0, 7), many];
  const said = await linesOf(
    describeUpdateAnyDraft,
    all.map((formatting_gone, at) => ({
      ...READ,
      files_gone: at < kinds.length ? [LONG_FILE] : [],
      formatting_gone,
      subject_now: LONG_SUBJECT,
    }))
  );
  for (const [at, line] of said.entries()) {
    assert.ok(line.length <= 256, line);
    assert.ok(
      line.includes(
        `its formatting (${all[at]?.map((each) => `"${each}"`).join(", ")})`
      ),
      line
    );
    assert.equal(line.includes(`"${LONG_FILE}"`), at < kinds.length, line);
  }
});

test("a call whose formatting has no room, or that does not say what goes, is refused, and the line says so", async () => {
  const gmail = gmailWith(formatted(SIGNED));
  const { body: _, ...textless } = READ;
  const { drop_formatting: __, ...undropped } = READ;
  const { formatting_gone: ___, ...unnamed } = READ;
  const files_gone = [`${"plan ".repeat(40)}.pdf (5 bytes)`];
  for (const [input, why] of [
    [{ ...READ, files_gone }, /no room.*or keep it with html/u],
    [
      { ...READ, formatting_gone: formattingIn(EACH.join("").repeat(2)) },
      /no room.*or keep it with html/u,
    ],
    [textless, /formatting goes only with body and no html/u],
    [{ ...READ, html: "<p>New</p>" }, /formatting goes only with body/u],
    [undropped, /drop_formatting: true/u],
    [{ ...READ, drop_formatting: false }, /drop_formatting: true/u],
    [unnamed, /all that goes in formatting_gone/u],
    [{ ...READ, formatting_gone: [] }, /all that goes in formatting_gone/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const line = await lineOf(describeUpdateAnyDraft, input);
    assert.match(line, /refused: /u);
    assert.match(line, why);
    assert.ok(line.length <= 256, line);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(updateAnyDraft, input, gmail);
    assert.equal(failure?._tag, "CallFailed", line);
    assert.deepEqual(sent, []);
  }
});

const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
/** Gmail's answer about the draft once somebody changed it: its message has another id. */
const renewed =
  (route: Route): Route =>
  (sent) =>
    readJson(JSON.stringify(route(sent)).replaceAll('"m9"', '"m10"'));

test("nothing changes when other formatting would go than the person read, or the draft is another by now", async () => {
  const gmail = gmailWith(formatted(SIGNED));
  const turned = { ...READ, formatting_gone: GOES.toReversed() };
  const kept = await allowed(updateAnyDraft, turned, gmail);
  assert.equal(kept.failure, undefined, "in any order");
  const others: readonly (readonly [readonly string[], Route])[] = [
    [["a signature"], gmail],
    [["a signature", "2 links"], gmail],
    [["a signature", "a link", "a table"], gmail],
    [["a signature", "a signature", "a link"], gmail],
    [["A signature", "a link"], gmail],
    // The person added a link in Gmail, took all of it out, or wrote something else in the signature.
    [
      GOES,
      gmailWith(formatted(`${SIGNED}<a href="https://example.com">b</a>`)),
    ],
    [GOES, gmailWith(formatted("<div>Hi</div>"))],
    [GOES, gmailWith(draftOf(PLAIN))],
    [GOES, renewed(gmailWith(formatted(SIGNED.replace("Bo", "Cy"))))],
  ];
  for (const [formatting_gone, route] of others) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(
      updateAnyDraft,
      { ...READ, formatting_gone },
      route
    );
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.deepEqual(changes, []);
  }
  // Changed while the new message was made.
  const late: Route = (sent) =>
    (sent.query?.format === "minimal" ? renewed(gmail) : gmail)(sent);
  const { changes, failure } = await allowed(updateAnyDraft, READ, late);
  assert.ok(failure instanceof NotHandedBack, String(failure));
  assert.deepEqual(changes, []);
});
