// A mail to more people than a line has room for: the person reads how many there are and how many are
// outside the sender's own domain, and it goes out only once they were shown the whole call.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import { describeSendDraft, sendDraft } from "../src/contracts.ts";
import { allowed, allowedUnseen, lineOf, linesOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";

const SHOWN = 256;
const people = (many: number, domain = "example.com") =>
  Array.from(
    { length: many },
    (_, at) => `Firstname Lastname${at} <firstname.lastname${at}@${domain}>`
  );
const mail = { ...SENDABLE, account: "work", id: "r1" };
const toForty = { ...mail, to: people(40) };
/** What an ordinary answer to many holds beside whom it goes to. */
const busy = {
  files: ["Minutes of the meeting.pdf (48213 bytes)"],
  is_answer: true,
  links_to: ["example.com", "docs.example.com", "a.example.com"],
  more_characters: 900,
  starts_with: "Dear all, happy holidays to every one of you. ".repeat(4),
  subject: "What we talked about on Thursday",
};

/** Gmail, with the draft as the call says it. */
const there =
  (to: readonly string[]): Route =>
  ({ method, path }: Sent) =>
    method === "GET" && path.endsWith("/drafts/r1")
      ? draftOf({}, { To: to.join(", ") })
      : { id: "x1", threadId: "t1" };
const reasonOf = (failure: Error | undefined) =>
  failure instanceof NeedsPersonApproval ? failure.reason : String(failure);

test("a mail to 40 people says how many, and goes out once the person was shown them all", async () => {
  assert.equal(
    await lineOf(describeSendDraft, toForty),
    '40 recipients. All at example.com. Send "Happy holidays" to them, subject "Hi", from "Bo <bo@example.com>", no reply-to set in the draft. More: open the whole call. As account "work"'
  );
  const route = there(toForty.to);
  const unseen = await allowedUnseen(sendDraft, toForty, route);
  assert.equal(reasonOf(unseen.failure), "not_shown_in_full");
  assert.deepEqual(unseen.sent, []);
  const { changes, failure } = await allowed(sendDraft, toForty, route);
  assert.equal(failure, undefined);
  assert.equal(changes.length, 1);
});

test("a mail to one person needs the whole call shown too", async () => {
  assert.match(
    await lineOf(describeSendDraft, mail),
    /^Send "Happy holidays"/u
  );
  const { failure, sent } = await allowedUnseen(
    sendDraft,
    mail,
    there(mail.to)
  );
  assert.equal(reasonOf(failure), "not_shown_in_full");
  assert.deepEqual(sent, []);
});

test("copies, blind copies and who is outside always stand, beside all an ordinary answer holds", async () => {
  const line = await lineOf(describeSendDraft, {
    ...toForty,
    ...busy,
    bcc: people(2),
    cc: [...people(5), ...people(3, "example.org")],
  });
  assert.ok(line.length <= SHOWN, line);
  assert.match(
    line,
    /^40 recipients, 8 cc, 2 BCC\. 3 OUTSIDE example\.com\. Send a mail to them, re "What we talked/u
  );
  assert.match(line, /, as an answer, LINKS TO /u);
  assert.match(line, /More: open the whole call\./u);
});

test("a formatted mail to many is still to be opened first", async () => {
  const line = await lineOf(describeSendDraft, {
    ...toForty,
    ...busy,
    cc: people(3, "example.org"),
    formatted: true,
    pictures: 3,
  });
  assert.ok(line.length <= SHOWN, line);
  assert.match(
    line,
    /^40 recipients, 3 cc\. 3 OUTSIDE example\.com\. FORMATTED: open the draft first\. Send it to them, /u
  );
  assert.match(line, /, LINKS TO 3 places, with 1 FILE\. /u);
});

test("an address that may look like another is counted where it is not named", async () => {
  const line = await lineOf(describeSendDraft, {
    ...mail,
    to: [...people(10), "Ada <ada@ex\u0430mple.com>"],
  });
  assert.match(
    line,
    /^11 recipients\. 1 OUTSIDE example\.com\. 1 WITH UNUSUAL LETTERS\. Send/u
  );
});

test("the case of a domain, a name beside an address or none make nobody an outsider", async () => {
  const to = [...people(10), "bo@EXAMPLE.com", "nobody we know"];
  assert.match(
    await lineOf(describeSendDraft, { ...mail, to }),
    /^12 recipients\. 1 OUTSIDE example\.com\. /u
  );
});

test("a draft without a sender leaves out who is outside, since it does not tell", async () => {
  assert.match(
    await lineOf(describeSendDraft, { ...toForty, from: null }),
    /^40 recipients\. Send "Happy holidays" to them/u
  );
});

test("many files go by their number, and the one who gets them is named", async () => {
  const files = Array.from(
    { length: 9 },
    (_, at) => `Minutes of the meeting ${at}.pdf (48213 bytes)`
  );
  const line = await lineOf(describeSendDraft, {
    ...mail,
    files,
    to: people(1),
  });
  assert.equal(
    line,
    'Send a mail to firstname.lastname0@example.com, re "Hi", from bo@example.com, with 9 FILES. As account "work". More: open the whole call'
  );
});

test("what has no room beside the numbers is refused, and nothing is sent", async () => {
  const input = {
    ...toForty,
    other_headers: [`X-Long: ${"word ".repeat(60)}`],
  };
  assert.equal(
    await lineOf(describeSendDraft, input),
    "This will be refused: it holds too much for one line beside whom it goes to: send this draft in Gmail"
  );
  const { failure, sent } = await runs(sendDraft, input, there(input.to));
  // The engine's code for a call its contract refuses, before anybody is asked.
  assert.ok(failure !== undefined && "code" in failure, String(failure));
  assert.equal(failure.code, "invalid_input");
  assert.deepEqual(sent, []);
});

/** What a mail can hold that a person has to know whatever room there is. */
const HOLDING = [
  [{ formatted: true }, /FORMATTED: open the draft/u],
  [{ is_answer: true }, /as an answer/u],
  [{ links_to: ["example.com", "example.org"] }, /LINKS TO/u],
  [{ other_headers: ["X-Priority: 1"] }, /header "X-Priority: 1"/u],
  [{ other_plain_text: true }, /OTHER/u],
  [{ reply_to: ["Eve <eve@example.org>"] }, /ANSWERS GO TO.*eve@example\.org/u],
  [{ files: busy.files }, /with (?:"Minutes|1 FILE)/u],
  [
    { cc: people(3, "example.org") },
    /3 cc.*3 OUTSIDE example\.com|cc .*cc .*cc /u,
  ],
  [{ bcc: people(1) }, /1 BCC|BCC /u],
] as const;
test.each(HOLDING)(
  "what a mail holds is said in every length of its line: %o",
  async (given, fact) => {
    const lines = await linesOf(
      describeSendDraft,
      Array.from({ length: 45 }, (_, at) => ({
        ...mail,
        from: `Bo <${"b".repeat(at * 5 + 1)}@example.com>`,
        ...given,
      }))
    );
    const running = lines.filter((line) => !line.startsWith("This will be"));
    assert.ok(running.length > 0 && running.length < lines.length);
    for (const line of running) {
      assert.match(line, fact);
    }
  }
);
