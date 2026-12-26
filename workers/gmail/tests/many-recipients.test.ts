// A mail to more people than a line has room for: the person reads how many there are and how many are
// outside the sender's own domain, and it goes out only once they were shown the whole call.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  describeCreateScheduled,
  describeSendDraft,
  sendDraft,
} from "../src/contracts.ts";
import { writtenIn } from "../src/mime.ts";
import { onePerson } from "../src/people.ts";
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

/** Long senders, so that every length of the line comes up: the name alone, then the address. */
const SENDERS = [
  ...Array.from(
    { length: 40 },
    (_, at) => `${"B".repeat(at * 6 + 1)} <bo@example.com>`
  ),
  ...Array.from(
    { length: 45 },
    (_, at) => `Bo <bo@${"b".repeat(at * 5 + 1)}.example.com>`
  ),
];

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
    '40 people. Everybody at example.com. Send "Happy holidays" to them, subject "Hi", from "Bo <bo@example.com>", no reply-to set in the draft. More: open the whole call. Some of it: people "firstname.lastname0@example.com". As account "work"'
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
    bcc: ["b0@example.com", "b1@example.com"],
    cc: [
      ...Array.from({ length: 5 }, (_, at) => `c${at}@example.com`),
      ...people(3, "example.org"),
    ],
  });
  assert.ok(line.length <= SHOWN, line);
  assert.match(
    line,
    /^40 people, 8 cc, 2 BCC, 3 link places\. 47 at example\.com, 3 elsewhere\. Send "Dear all,…" \(1084\) to them, /u
  );
  assert.match(
    line,
    /, as an answer, with "Minutes of the meeting\.pdf \(48213 bytes\)"\. /u
  );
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
    /^40 people, 3 cc, 3 link places\. 40 at example\.com, 3 elsewhere\. FORMATTED: open the draft first\. Send it to them, /u
  );
  assert.match(line, /, as an answer, with 1 FILE\. /u);
});

test("an address that may look like another is counted, and the first name to read, with its letter by number", async () => {
  const line = await lineOf(describeSendDraft, {
    ...mail,
    links_to: ["example.org"],
    to: [...people(10), "Ada <ada@ex\u0430mple.com>"],
  });
  assert.match(
    line,
    /^11 people, 1 link place\. 10 at example\.com, 1 elsewhere\. 1 WITH UNUSUAL LETTERS\. Send.* Some of it: people "ada@ex\[U\+0430\]mple\.com"/u
  );
});

test("an address that may look like another is named before who is elsewhere, without any link too", async () => {
  const line = await lineOf(describeSendDraft, {
    ...mail,
    to: [...people(12), "a1@example.org", "zed@ex\u0430mple.com"],
  });
  assert.match(
    line,
    /^14 people\. .*2 elsewhere\. 1 WITH UNUSUAL LETTERS\. .* Some of it: people "zed@ex\[U\+0430\]mple\.com"/u
  );
});

test("a reply to many whose names are their addresses again counts each as one", async () => {
  const to = Array.from({ length: 14 }, (_, at) => {
    const address = `firstname.lastname${at}@example.com`;
    return at % 2 === 0
      ? `'${address}' <${address}>`
      : `Ada (${address}) <${address}>`;
  });
  assert.deepEqual(writtenIn(to.join(", ")), to);
  assert.match(
    await lineOf(describeSendDraft, { ...mail, to }),
    /^14 people\. Everybody at example\.com\. /u
  );
});

const others = (many: number) =>
  Array.from({ length: many }, (_, at) => `person${at}@example.org`);
/** Headers that hold many people, of which a comma alone makes one entry. */
const MERGED = {
  "a quote in a comment": `eve@example.org (6" pipe), ${others(20).join(", ")}, bob@example.com`,
  "a quote in a comment, a name last": `eve@example.org (6" pipe), ${others(20).join(", ")}, Bob <bob@example.com>`,
  "an angle bracket in a comment": `eve@example.org (<), ${others(20).join(", ")}, bob@example.com`,
  "people without a domain": `eve ("), ${Array.from({ length: 20 }, (_, at) => `colleague${at}`).join(", ")}, Bob <bob@example.com>`,
  semicolons: `eve@example.org; ${others(20).join("; ")}; bob@example.com`,
  "semicolons, a name last": `eve@example.org; ${others(20).join("; ")}; Bob <bob@example.com>`,
};
test.each(Object.entries(MERGED))(
  "people who stand in one entry are never counted as one, nor said by the last of them: %s",
  async (_, header) => {
    const to = writtenIn(header);
    assert.equal(to.length, 1);
    const input = { ...mail, to };
    assert.equal(
      await lineOf(describeSendDraft, input),
      "This will be refused: it holds a recipient that cannot be read as one address: send this draft in Gmail"
    );
    const { failure, sent } = await runs(sendDraft, input, there(to));
    assert.ok(failure !== undefined && "code" in failure, String(failure));
    assert.equal(failure.code, "invalid_input");
    assert.deepEqual(sent, []);
    // Beside others too, in every one of the three headers.
    const lines = await linesOf(describeSendDraft, [
      { ...toForty, bcc: to },
      { ...toForty, cc: to },
      { ...toForty, to: [...toForty.to, ...to] },
    ]);
    for (const line of lines) {
      assert.match(line, /cannot be read as one address/u);
    }
  }
);

test("a mail at a time says such an entry whole in its shortest line too", async () => {
  const entry = "eve@example.org; person0@example.org; Bob <bob@example.com>";
  const lines = await linesOf(
    describeCreateScheduled,
    SENDERS.map((from) => ({
      ...mail,
      files: [`${"m".repeat(36)}.pdf (48213 bytes)`],
      from,
      send_at: "2026-12-26T08:00:00+01:00",
      to: [entry],
    }))
  );
  const running = lines.filter((line) => !/refused/iu.test(line));
  // In the shortest one the sender is their address alone.
  assert.ok(running.some((line) => line.includes("from bo@")));
  assert.ok(running.length < lines.length);
  for (const line of running) {
    assert.ok(line.includes(entry), line);
  }
});

test("an entry of several people that fits stands whole, however little room there is, now or at a time", async () => {
  const header = "eve@example.org; person0@example.org; Bob <bob@example.com>";
  const calls = Array.from({ length: 30 }, (_, at) => ({
    ...mail,
    is_answer: true,
    links_to: ["www.example.com", "maps.example.com"],
    subject: "s".repeat(at * 4 + 1),
    to: writtenIn(header),
  }));
  const lines = [
    ...(await linesOf(describeSendDraft, calls)),
    ...(await linesOf(
      describeCreateScheduled,
      calls.map((each) => ({ ...each, send_at: "2026-12-26T08:00:00+01:00" }))
    )),
  ];
  const running = lines.filter((line) => !/refused/iu.test(line));
  assert.ok(running.length > 30);
  for (const line of running) {
    assert.ok(line.includes(header), line);
  }
});

const ADA = "ada@example.com";
/** Another address, which begins as hers does. */
const LONGER = `${ADA}.example.org`;
test.each([
  ["ada@example.com", "ada@example.com"],
  ["Ada <ada@example.com>", "ada@example.com"],
  ["Lovelace, Ada <ada@example.com>", "ada@example.com"],
  ["P0 <x> <ada@example.com>", "ada@example.com"],
  ["ada@example.com <ada@example.com>", "ada@example.com"],
  ["'Ada@example.com' <ada@example.com>", "ada@example.com"],
  ["Ada (ada@example.com) <ada@example.com>", "ada@example.com"],
  ["O'Brien <ada@example.com>", "ada@example.com"],
  // One pair of quotes, and the whole address, not the start of another one.
  ["''ada@example.com'' <ada@example.com>", undefined],
  ["'eve@example.org' <ada@example.com>", undefined],
  [`${LONGER}; <ada@example.com>`, undefined],
  [`${LONGER} <ada@example.com>`, undefined],
  [`(${LONGER}) <ada@example.com>`, undefined],
  ["eve@example.org (ada@example.com) <ada@example.com>", undefined],
  ["(ada@example.com) eve@example.org <ada@example.com>", undefined],
  // People without a domain.
  ["eve; Ada <ada@example.com>", undefined],
  ['eve ("), bob, Ada <ada@example.com>', undefined],
  ["eve (<), bob, Ada <ada@example.com>", undefined],
  // What some programs decode to two people.
  ["=?utf-8?q?eve=40example.org=2C?=ada@example.com", undefined],
  ["Ada <=?utf-8?q?eve=40example.org=2C?=ada@example.com>", undefined],
  // The Kelvin sign is no k.
  ["\u212Aim@example.com <kim@example.com>", undefined],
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

test("somebody named several times counts once, in the first header that names them", async () => {
  const ten = people(10);
  assert.match(
    await lineOf(describeSendDraft, {
      ...mail,
      bcc: [...ten, "new@example.com"],
      cc: [...ten, ...people(2, "example.org")],
      to: [...ten, ...ten.map((each) => each.toUpperCase())],
    }),
    /^10 people, 2 cc, 1 BCC\. 11 at example\.com, 2 elsewhere\. /u
  );
});

test("two addresses that differ in the Kelvin sign are two people", async () => {
  assert.match(
    await lineOf(describeSendDraft, {
      ...mail,
      to: [...people(12), "kim@example.com", "\u212Aim@example.com"],
    }),
    /^14 people\. .*1 WITH UNUSUAL LETTERS\. .* Some of it: people "\[U\+212A\]im@/u
  );
});

/** The written form of a domain with an ü in it. */
const WRITTEN = "xn--mnchen-3ya.example.com";
test("a domain is one however it is written, and a name in brackets makes nobody an outsider", async () => {
  const to = [
    "a@m\u00FCnchen.example.com",
    `b@${WRITTEN}`,
    "c@M\u00DCNCHEN.EXAMPLE.COM",
    ...Array.from({ length: 9 }, (_, at) => `P <x> <p${at}@${WRITTEN}>`),
  ];
  const line = await lineOf(describeSendDraft, {
    ...mail,
    from: `Dee <x> <dee@${WRITTEN}>`,
    to,
  });
  assert.match(line, /^12 people\. 2 WITH UNUSUAL LETTERS\. /u);
  assert.doesNotMatch(line, /elsewhere/u);
  assert.match(
    await lineOf(describeSendDraft, {
      ...toForty,
      from: "bo@example.net",
      to: [...people(20, "example.net"), "eve@ex%61mple.net"],
    }),
    /^21 people\. 20 people at example\.net, 1 elsewhere\. /u
  );
});

test("that all are at one domain goes before how the text begins does", async () => {
  const line = await lineOf(describeSendDraft, {
    ...toForty,
    ...busy,
    links_to: [],
    reply_to: ["Team <team-of-the-garden@example.com>"],
  });
  assert.match(line, /^40 people\. Send "Dear/u);
});

test("a mail to nobody at the sender's own domain says so", async () => {
  assert.match(
    await lineOf(describeSendDraft, {
      ...mail,
      to: people(12, "example.org"),
    }),
    /^12 people\. Nobody at example\.com, 12 elsewhere\. /u
  );
});

test("a draft without a sender, or with two, leaves out who is outside, since it does not tell", async () => {
  const lines = await linesOf(
    describeSendDraft,
    [null, "eve@example.org, Bo <bo@example.com>"].map((from) => ({
      ...toForty,
      from,
    }))
  );
  for (const line of lines) {
    assert.match(line, /^40 people\. Send "Happy holidays" to them/u);
  }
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
  // The engine's code for a call its contract refuses.
  assert.ok(failure !== undefined && "code" in failure, String(failure));
  assert.equal(failure.code, "invalid_input");
  assert.deepEqual(sent, []);
});

/** What a mail can hold that a person has to know whatever room there is. */
const HOLDING = [
  [{ formatted: true }, /FORMATTED: open the draft/u],
  [{ is_answer: true }, /as an answer/u],
  [{ links_to: ["example.com", "example.org"] }, /LINKS TO|2 link places/u],
  [
    {
      links_shown_as: [{ place: "pay.example.org", shown_as: "example.com" }],
      links_to: ["pay.example.org", "docs.example.com"],
    },
    /LINKS TO pay\.example\.org \(SHOWN AS "example\.com"\)/u,
  ],
  [{ other_headers: ["X-Priority: 1"] }, /header "X-Priority: 1"/u],
  [{ other_plain_text: true }, /OTHER/u],
  [{ reply_to: ["Eve <eve@example.org>"] }, /ANSWERS GO TO.*eve@example\.org/u],
  [{ files: busy.files }, /with (?:"Minutes|1 FILE)/u],
  [{ pictures: 3 }, /3 PICTURES/u],
  [{ subject: null }, /no subject/u],
  [{ starts_with: "" }, /a mail WITHOUT TEXT/u],
  [
    { cc: ["c0@example.org", "c1@example.org", "c2@example.org"] },
    /3 cc.* at [^ ]*example\.com, (?:3|4|43) elsewhere|cc .*cc .*cc /u,
  ],
  [
    { bcc: ["eve@example.org"] },
    /1 BCC.* at [^ ]*example\.com, (?:1|2|41) elsewhere|BCC "?eve@example\.org/u,
  ],
  [
    { cc: ["Ada <ada@ex\u0430mple.com>"] },
    /1 WITH UNUSUAL LETTERS|ADDRESS WITH UNUSUAL LETTERS: ada@xn--/u,
  ],
] as const;
test.each(
  HOLDING.flatMap(([given, fact]) =>
    [1, 40].map((many) => [many, given, fact] as const)
  )
)(
  "what a mail holds is said in every length of its line, to %i: %o",
  async (many, given, fact) => {
    const lines = await linesOf(
      describeSendDraft,
      SENDERS.map((from) => ({ ...mail, from, to: people(many), ...given }))
    );
    const running = lines.filter((line) => !line.startsWith("This will be"));
    assert.ok(running.length > 0 && running.length < lines.length);
    for (const line of running) {
      assert.match(line, fact);
    }
  }
);

test("a place outside the sender's domain is the first name to read, a host below it is not outside", async () => {
  const inside = ["example.com", "a.example.com", "docs.example.com:8080"];
  const lines = await linesOf(
    describeSendDraft,
    [
      [...inside, "example.org"],
      [...inside, "badexample.com"],
      [...inside, "A LINK NOBODY CAN READ"],
      [...inside, "OPENS AN APP: app://example.com"],
      [...inside, "eve@example.net"],
      inside,
    ].map((links_to) => ({
      ...toForty,
      cc: ["Eve <eve@example.org>"],
      links_to,
    }))
  );
  assert.deepEqual(
    lines.map(
      (line) => /Some of it: (?<first>.*?"[^"]*")/u.exec(line)?.groups?.first
    ),
    [
      'link places "example.org"',
      'link places "badexample.com"',
      'link places "A LINK NOBODY CAN READ"',
      'link places "OPENS AN APP: app://example.com"',
      'link places "eve@example.net"',
      // Nowhere outside to lead to: then who is outside.
      'cc "eve@example.org"',
    ]
  );
});

test("a draft without a sender says no place to be inside", async () => {
  assert.match(
    await lineOf(describeSendDraft, {
      ...toForty,
      from: null,
      links_to: ["example.com"],
    }),
    /^40 people, 1 link place\. .* Some of it: link place "example\.com"/u
  );
});
