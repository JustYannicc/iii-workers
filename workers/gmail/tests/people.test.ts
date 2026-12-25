// An entry of a header that is not surely one address stands whole wherever a line is read from it: a
// program may read several people in it, and naming one would hide the others.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  createDraft,
  describeCreateScheduled,
  describeDeleteDraft,
  describeReportSpam,
  describeSendDraft,
  describeUnsubscribe,
  howToUnsubscribe,
  InvalidMessage,
  NotWhatWasApproved,
  reportSpam,
  sendDraft,
  updateDraft,
} from "../src/contracts.ts";
import { addressesIn, writtenIn } from "../src/mime.ts";
import { onePerson } from "../src/people.ts";
import { allowed, linesOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";
import { b64 } from "./harness.ts";

const mail = { ...SENDABLE, account: "work", id: "r1" };
const REFUSED =
  "it holds a recipient that cannot be read as one address: send this draft in Gmail";
const AT = "2026-12-26T08:00:00+01:00";

const decodedDraft = Schema.decodeUnknownSync(
  Schema.Struct({ message: Schema.Struct({ raw: Schema.String }) })
);

const others = (many: number) =>
  Array.from({ length: many }, (_, at) => `person${at}@example.org`);
/** Headers that hold many people, of which a comma alone makes one entry. */
const MERGED = {
  "a quote in a comment": `eve@example.org (6" pipe), ${others(20).join(", ")}, bob@example.com`,
  "a quote in a comment, a name last": `eve@example.org (6" pipe), ${others(20).join(", ")}, Bob <bob@example.com>`,
  "an angle bracket in a comment": `eve@example.org (<), ${others(20).join(", ")}, bob@example.com`,
  semicolons: `eve@example.org; ${others(20).join("; ")}; bob@example.com`,
  "people without a domain, a name last": `eve ("), ${Array.from({ length: 60 }, (_, at) => `colleague${at}`).join(", ")}, Bob <bob@example.com>`,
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
      [
        "This will be refused",
        "This will be REFUSED, whatever is answered",
      ].flatMap((begins) => calls.map(() => `${begins}: ${REFUSED}`))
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
  ["'ada@example.com' <ada@example.com>", "ada@example.com"],
  ["'Ada@Example.com' <ada@example.com>", "ada@example.com"],
  ["Ada (ada@example.com) <ada@example.com>", "ada@example.com"],
  ["Ada (eve@example.org) <ada@example.com>", undefined],
  ["eve@example.org (ada@example.com) <ada@example.com>", undefined],
  ["'eve@example.org' <ada@example.com>", undefined],
  ["''ada@example.com'' <ada@example.com>", undefined],
  ["\u212Aim@example.com <kim@example.com>", undefined],
  ["=?utf-8?q?eve=40example.org=2C?=bob@example.com", undefined],
  ["eve; Bob <bob@example.com>", undefined],
  ['eve ("), carl, Bob <bob@example.com>', undefined],
  ["eve (<), carl, Bob <bob@example.com>", undefined],
])(
  "an entry is one person only when it can be nobody else: %s",
  (entry, address) => {
    assert.equal(onePerson(entry)?.address, address);
  }
);

/** The line of each function that names somebody from a header, for the same people. */
const allFive = async (header: string, subject = "Hi") => {
  const to = writtenIn(header);
  const [from = ""] = addressesIn(header);
  const lines = await Promise.all([
    linesOf(describeSendDraft, [{ ...mail, is_answer: true, subject, to }]),
    linesOf(describeCreateScheduled, [
      { ...mail, is_answer: true, send_at: AT, subject, to },
    ]),
    linesOf(describeDeleteDraft, [
      { bcc: [], cc: [], id: "r1", message_id: "m9", snippet: "", subject, to },
    ]),
    linesOf(describeUnsubscribe, [
      {
        body: "unsubscribe",
        from,
        message_id: "m1",
        subject,
        to: ["leave@example.com"],
      },
    ]),
    linesOf(describeReportSpam, [{ message_ids: ["m1"], senders: [from] }]),
  ]);
  return lines.flat();
};

const NEWS = "news-of-the-garden-club@example.com";
/** Every way in which a name says its own address again. */
const NAMED_SO = [
  `"${NEWS}" <${NEWS}>`,
  `'${NEWS}' <${NEWS}>`,
  `"'${NEWS}'" <${NEWS}>`,
  `${NEWS} <${NEWS}>`,
  `"News (${NEWS})" <${NEWS}>`,
];
test.each(NAMED_SO)(
  "somebody named by their own address is one person: %s",
  async (header) => {
    assert.deepEqual(addressesIn(header), [NEWS]);
    for (const line of await allFive(header, "s".repeat(80))) {
      assert.match(line, /news-of-the-garden-club@example\.com/u);
      assert.doesNotMatch(line, /refused/iu);
    }
    // Three of them in one ordinary answer.
    const [three] = await linesOf(describeSendDraft, [
      { ...mail, is_answer: true, to: writtenIn(`${header}, `.repeat(3)) },
    ]);
    assert.doesNotMatch(three ?? "", /refused/iu);
    // Reported by that address, from the person's yes to the mail in Spam.
    const { changes, failure } = await allowed(
      reportSpam,
      { message_ids: ["m1"], senders: [NEWS] },
      ({ method }) =>
        method === "GET"
          ? {
              id: "m1",
              payload: { headers: [{ name: "From", value: header }] },
              threadId: "t1",
            }
          : {}
    );
    assert.equal(failure, undefined);
    assert.equal(changes.length, 1);
  }
);

test.each([
  'eve ("), carl, Bob <bob@example.com>',
  "=?utf-8?q?eve=40example.org=2C?=bob@example.com",
  "eve; Bob <bob@example.com>",
])(
  "people without a domain or in an encoded word are never left out: %s",
  async (header) => {
    for (const long of [2, 30, 60, 90, 120]) {
      // oxlint-disable-next-line no-await-in-loop -- one length after the other.
      for (const line of await allFive(header, "s".repeat(long))) {
        assert.match(line, /eve|refused/iu);
      }
    }
  }
);

test("two addresses that only look alike stay two in a reply to all", async () => {
  const kelvin = "\u212Aim@example.com";
  const { changes, failure } = await runs(
    createDraft,
    { body: "Hi", reply_all: true, reply_to_message_id: "m1" },
    ({ method, path }) => {
      if (path.endsWith("/sendAs")) {
        return { sendAs: [{ isPrimary: true, sendAsEmail: "bo@example.com" }] };
      }
      return method === "GET"
        ? {
            id: "m1",
            payload: {
              headers: [
                { name: "From", value: "ada@example.com" },
                {
                  name: "To",
                  value: `kim@example.com, ${kelvin}, KIM@example.com`,
                },
              ],
            },
            threadId: "t1",
          }
        : draftOf();
    }
  );
  assert.equal(failure, undefined);
  const { message } = decodedDraft(changes[0]?.body);
  const raw = Buffer.from(message.raw, "base64url").toString();
  // Kim in capitals is Kim again; the one that only looks alike is somebody else.
  assert.equal(raw.match(/^.*im@example\.com/gmu)?.length, 2, raw);
});

/** Gmail with a draft, as it is written too, which a change of it reads. */
const draftThere: Route = ({ query }) =>
  query?.format === "raw"
    ? {
        id: "r1",
        message: {
          id: "m9",
          raw: b64("Subject: Hi\r\nTo: ada@example.com\r\n\r\nHi"),
          threadId: "t9",
        },
      }
    : draftOf();

const NOT_ONE = [
  "Ada <ada@example.com>, Bob <bob@example.org>",
  "Ada <ada@example.com>; Bob <bob@example.org>",
  "ada@example.com, bob@example.org",
  "ada@example.com; Bob <bob@example.org>",
  "a\u200Bda@example.com",
  '"Ada" <a\u200Bda@example.com>',
  "ada",
];
test.each(NOT_ONE)(
  "an entry a call gives names one person, or nothing is written: %s",
  async (entry) => {
    for (const field of ["to", "cc", "bcc"] as const) {
      const input = { body: "Hi", [field]: ["cy@example.com", entry] };
      for (const made of [
        // oxlint-disable-next-line no-await-in-loop -- one call after the other.
        await runs(createDraft, input, draftThere),
        // oxlint-disable-next-line no-await-in-loop -- one call after the other.
        await runs(updateDraft, { ...input, id: "r1" }, draftThere),
      ]) {
        assert.ok(made.failure instanceof InvalidMessage, String(made.failure));
        assert.ok(
          made.failure.message.includes(`${field}[1] is not surely one`)
        );
        assert.match(made.failure.message, /one entry for each person/u);
        assert.doesNotMatch(made.failure.message, /ada|bob/u);
        assert.deepEqual(made.changes, []);
      }
    }
  }
);

test("one person is taken whatever a quoted name of theirs says", async () => {
  const { changes, failure } = await runs(
    createDraft,
    {
      body: "Hi",
      to: [
        "ada@example.com",
        "Lovelace, Ada <ada@example.com>",
        '"eve@example.org via Garden; Club" <club@example.com>',
        "'bo@example.com' <bo@example.com>",
      ],
    },
    () => draftOf()
  );
  assert.equal(failure, undefined);
  assert.equal(changes.length, 1);
});
