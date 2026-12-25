// An entry of a header that is not surely one address stands whole wherever a line is read from it: a
// program may read several people in it, and naming one would hide the others.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeCreateScheduled,
  describeDeleteDraft,
  describeSendDraft,
  howToUnsubscribe,
  NotWhatWasApproved,
  reportSpam,
  sendDraft,
} from "../src/contracts.ts";
import { addressesIn, writtenIn } from "../src/mime.ts";
import { onePerson } from "../src/people.ts";
import { allowed, linesOf, runs } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";

const mail = { ...SENDABLE, account: "work", id: "r1" };
const REFUSED =
  "This will be REFUSED, whatever is answered: it holds a recipient that cannot be read as one address: send this draft in Gmail";
const AT = "2026-12-26T08:00:00+01:00";

const others = (many: number) =>
  Array.from({ length: many }, (_, at) => `person${at}@example.org`);
/** Headers that hold many people, of which a comma alone makes one entry. */
const MERGED = {
  "a quote in a comment": `eve@example.org (6" pipe), ${others(20).join(", ")}, bob@example.com`,
  "a quote in a comment, a name last": `eve@example.org (6" pipe), ${others(20).join(", ")}, Bob <bob@example.com>`,
  "an angle bracket in a comment": `eve@example.org (<), ${others(20).join(", ")}, bob@example.com`,
  semicolons: `eve@example.org; ${others(20).join("; ")}; bob@example.com`,
  "semicolons, a name last": `eve@example.org; ${others(20).join("; ")}; Bob <bob@example.com>`,
};
test.each(Object.entries(MERGED))(
  "people who stand in one entry are never said by the last of them: %s",
  async (_, header) => {
    const to = writtenIn(header);
    assert.equal(to.length, 1);
    const calls = [
      { ...mail, to },
      { ...mail, cc: to },
      { ...mail, bcc: to },
    ];
    const lines = [
      ...(await linesOf(describeSendDraft, calls)),
      ...(await linesOf(
        describeCreateScheduled,
        calls.map((each) => ({ ...each, send_at: AT }))
      )),
    ];
    assert.deepEqual(
      lines,
      lines.map(() => REFUSED)
    );
    const { failure, sent } = await runs(sendDraft, { ...mail, to }, () =>
      draftOf({}, { To: header })
    );
    assert.equal(failure?._tag, "CallFailed");
    assert.deepEqual(sent, []);
    // Deleting the draft reaches nobody, so it is not refused, and says that they are more.
    const deleting = await linesOf(describeDeleteDraft, [
      {
        bcc: [],
        cc: [],
        id: "r1",
        message_id: "m9",
        snippet: "",
        subject: "Hi",
        to,
      },
    ]);
    assert.match(deleting[0] ?? "", /to at least 1 who do not fit here/u);
  }
);

const TWO = "eve@example.org; person0@example.org; Bob <bob@example.com>";
test("an entry of several people that fits stands whole, however little room there is", async () => {
  const calls = Array.from({ length: 30 }, (_, at) => ({
    ...mail,
    is_answer: true,
    links_to: ["www.example.com", "maps.example.com"],
    subject: "s".repeat(at * 4 + 1),
    to: writtenIn(TWO),
  }));
  const lines = [
    ...(await linesOf(describeSendDraft, calls)),
    ...(await linesOf(
      describeCreateScheduled,
      calls.map((each) => ({ ...each, send_at: AT }))
    )),
    ...(await linesOf(
      describeSendDraft,
      calls.map((each) => ({
        ...each,
        reply_to: writtenIn(TWO),
        to: ["ada@example.com"],
      }))
    )),
  ];
  const running = lines.filter((line) => !/refused/iu.test(line));
  assert.ok(running.length > 30, String(running.length));
  for (const line of running) {
    assert.ok(line.includes(TWO), line);
  }
});

test("whose list or spam it is, is all its From says when that is not surely one", async () => {
  const from = {
    id: "m1",
    payload: {
      headers: [
        { name: "From", value: TWO },
        { name: "List-Unsubscribe", value: "<mailto:leave@example.com>" },
      ],
    },
    threadId: "t1",
  };
  const how = await runs(howToUnsubscribe, { message_id: "m1" }, () => from);
  assert.ok(how.result._tag === "Success", JSON.stringify(how.result));
  assert.equal(how.result.success.mail?.from, TWO);
  const spam = { message_ids: ["m1"], senders: ["bob@example.com"] };
  const one = await allowed(reportSpam, spam, () => from);
  assert.ok(one.failure instanceof NotWhatWasApproved, String(one.failure));
  assert.deepEqual(one.changes, []);
  assert.deepEqual(addressesIn('"Lovelace, Ada" <ada@example.com>, bo'), [
    "ada@example.com",
    "bo",
  ]);
});

test.each([
  ["ada@example.com", "ada@example.com"],
  ["Ada <ada@example.com>", "ada@example.com"],
  ["Lovelace, Ada <ada@example.com>", "ada@example.com"],
  ["P0 <x> <ada@example.com>", "ada@example.com"],
  ["ada@example.com <ada@example.com>", "ada@example.com"],
  ["nobody we know", undefined],
  ["Team: ada@example.com", undefined],
  ["ada@example.com;", undefined],
  ["ada@example.com (at work)", undefined],
  ["ada@example.com@example.org", undefined],
  ["Eve eve@example.org <ada@example.com>", undefined],
  ["Eve eve\uFF20example.org <ada@example.com>", undefined],
  ["a\u200Bda@example.com", undefined],
  ["<ada@example.com> eve", undefined],
])(
  "an entry is one person only when it can be nobody else: %s",
  (entry, address) => {
    assert.equal(onePerson(entry)?.address, address);
  }
);
