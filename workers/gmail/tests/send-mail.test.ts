// A mail written in the call itself: one call and one yes, for a new one and for an answer.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Predicate } from "effect";
import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import { describeSendMessage, sendMessage } from "../src/contracts.ts";
import {
  allowed,
  allowedUnseen,
  denied,
  lineOf,
  linesOf,
  runs,
  untyped,
} from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { fromSession, once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";
import { sendsMeet } from "./not-taken.ts";
import type { Meets } from "./not-taken.ts";

const MAIL = {
  account: "work",
  body: "Hi Ada,\n\nthe plants arrived.\n\nBo",
  from: "bo@example.com",
  subject: "Plants",
  to: ["Ada <ada@example.com>"],
};
const ANSWER = {
  ...MAIL,
  cc: ["cy@example.com"],
  from: "bo-work@example.com",
  reply_to_message_id: "m1",
  subject: "Re: Plants",
};

const SEND_AS = {
  sendAs: [
    {
      displayName: "Bo",
      isDefault: true,
      isPrimary: true,
      sendAsEmail: "bo@example.com",
    },
    {
      displayName: "Bo at work",
      sendAsEmail: "bo-work@example.com",
      verificationStatus: "accepted",
    },
  ],
};
/** The mail answered, which came to an alias. */
const ORIGINAL = {
  id: "m1",
  payload: {
    headers: [
      { name: "From", value: "Ada <ada@example.com>" },
      { name: "To", value: "bo-work@example.com, eve@example.com" },
      { name: "Subject", value: "Plants" },
      { name: "Message-ID", value: "<m1@example.com>" },
    ],
  },
  threadId: "t1",
};
const SENT = { id: "m9", labelIds: ["SENT"], threadId: "t1" };

const there: Route = ({ method, path }) => {
  if (method !== "GET") {
    return SENT;
  }
  return path.endsWith("/settings/sendAs") ? SEND_AS : ORIGINAL;
};

const rawIn = (sent: Sent | undefined) => {
  const raw = Predicate.hasProperty(sent?.body, "raw") ? sent.body.raw : "";
  return Buffer.from(String(raw), "base64url").toString("utf-8");
};
/** The headers of the mail that went out, and its text. */
const mailIn = (sent: Sent | undefined) => {
  const [head = "", text = ""] = rawIn(sent).split("\r\n\r\n");
  return {
    lines: head.split("\r\n").filter((line) => !line.startsWith("Content-")),
    text: Buffer.from(text, "base64").toString("utf-8"),
  };
};
const reasonOf = (failure: Error | undefined) =>
  failure instanceof NeedsPersonApproval ? failure.reason : String(failure);

test("a new mail goes out in one call, exactly as the call has it", async () => {
  const { changes, result, sent } = await allowed(sendMessage, MAIL, there);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    id: "m9",
    label_ids: ["SENT"],
    thread_id: "t1",
  });
  assert.equal(sent.length, 2);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.path, "/gmail/v1/users/me/messages/send");
  assert.deepEqual(Object.keys(changes[0].body ?? {}), ["raw"]);
  assert.deepEqual(mailIn(changes[0]), {
    lines: [
      "From: Bo <bo@example.com>",
      "To: Ada <ada@example.com>",
      "Subject: Plants",
      "MIME-Version: 1.0",
    ],
    text: "Hi Ada,\r\n\r\nthe plants arrived.\r\n\r\nBo",
  });
});

test("an answer joins its conversation, from the address it names, to those the call names alone", async () => {
  const { changes, failure } = await allowed(sendMessage, ANSWER, there);
  assert.equal(failure, undefined);
  assert.equal(changes.length, 1);
  assert.ok(Predicate.hasProperty(changes[0]?.body, "threadId"));
  assert.equal(changes[0].body.threadId, "t1");
  // Nobody of the mail answered is added: eve@ got it too, and is not in the call.
  assert.deepEqual(mailIn(changes[0]).lines, [
    "From: Bo at work <bo-work@example.com>",
    "To: Ada <ada@example.com>",
    "Cc: cy@example.com",
    "Subject: Re: Plants",
    "In-Reply-To: <m1@example.com>",
    "References: <m1@example.com>",
    "MIME-Version: 1.0",
  ]);
});

test("the person reads whom it goes to, the subject, the text and who it is from", async () => {
  const answers = "answers go where Gmail's settings say for that address";
  assert.deepEqual(
    await linesOf(describeSendMessage, [
      { ...MAIL, body: "The plants arrived." },
      { ...ANSWER, bcc: ["dee@example.com"], body: "Thanks." },
      { ...MAIL, body: "" },
    ]),
    [
      `Send "The plants arrived." to "Ada <ada@example.com>", subject "Plants", from "bo@example.com", ${answers}. As account "work"`,
      `Send "Thanks." to "Ada <ada@example.com>", cc "cy@example.com", BCC "dee@example.com", subject "Re: Plants", from "bo-work@example.com", as an answer, ${answers}. As account "work"`,
      `Send a mail WITHOUT TEXT to "Ada <ada@example.com>", subject "Plants", from "bo@example.com", ${answers}. As account "work"`,
    ]
  );
});

test("copies and blind copies go out as the call names them", async () => {
  const { changes, failure } = await allowed(
    sendMessage,
    { ...MAIL, bcc: ["dee@example.com"], cc: ["cy@example.com"] },
    there
  );
  assert.equal(failure, undefined);
  const { lines } = mailIn(changes[0]);
  assert.ok(lines.includes("Cc: cy@example.com"), lines.join("\n"));
  assert.ok(lines.includes("Bcc: dee@example.com"), lines.join("\n"));
});

test("a mail from an address that is not the account's is not sent", async () => {
  const input = { ...MAIL, from: "eve@example.com" };
  const { changes, failure } = await allowed(sendMessage, input, there);
  assert.match(String(failure?.message), /not one of the account's own/u);
  assert.deepEqual(changes, []);
});

test("a long text is cut in the line with its length, and never makes the person open Gmail", async () => {
  const body = `${"The plants arrived today. ".repeat(80)}https://example.com/plants`;
  const line = await lineOf(describeSendMessage, { ...MAIL, body });
  assert.ok(line.length <= 256, line);
  assert.match(line, /^Send "The plants arrived today\. .*…" \(2,106/u);
  assert.match(line, /link/u);
  assert.doesNotMatch(line, /FORMATTED|draft/u);
  const { changes, failure } = await allowed(
    sendMessage,
    { ...MAIL, body },
    there
  );
  assert.equal(failure, undefined);
  assert.equal(mailIn(changes[0]).text, body);
});

test("nothing is asked of Gmail without a yes to the whole call", async () => {
  const none = await runs(sendMessage, MAIL, there);
  assert.equal(none.failure?._tag, "NeedsPersonApproval");
  const no = await denied(sendMessage, MAIL, there);
  assert.equal(no.failure?._tag, "NeedsPersonApproval");
  const unseen = await allowedUnseen(sendMessage, MAIL, there);
  assert.equal(reasonOf(unseen.failure), "not_shown_in_full");
  assert.deepEqual([none.sent, no.sent, unseen.sent], [[], [], []]);
});

test("one yes sends one mail, and no other one", async () => {
  const { run, sent } = gmail((request) => ok(there(request)));
  const first = await run(once(sendMessage, MAIL));
  assert.equal(first._tag, "Success");
  for (const input of [MAIL, { ...MAIL, to: ["eve@example.com"] }]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const again = await run(call(sendMessage, input, fromSession));
    assert.ok(again._tag === "Failure");
    assert.equal(again.failure._tag, "NeedsPersonApproval");
  }
  assert.equal(sent.filter(({ method }) => method !== "GET").length, 1);
});

test("a call no approval helps is refused before anybody is asked, and its line says so", async () => {
  for (const [input, why] of [
    [{ ...MAIL, to: [] }, /goes to nobody/u],
    [
      { ...MAIL, to: ["ada@example.com, eve@example.com"] },
      /one entry for each person/u,
    ],
    [{ ...MAIL, bcc: ["ada@localhost"] }, /one entry for each person/u],
    [{ ...MAIL, from: "Bo" }, /from is not surely one/u],
    [
      { ...MAIL, subject: "Plants\r\nBcc: eve@example.com" },
      /has a line break/u,
    ],
    [
      { ...MAIL, to: ["Ada\r\nBcc: eve <ada@example.com>"] },
      /has a line break/u,
    ],
    [{ ...MAIL, from: "Bo\nX <bo@example.com>" }, /has a line break/u],
    [{ ...MAIL, body: "x".repeat(50_001) }, /too long to be read in a call/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const [line, { failure, sent }] = await Promise.all([
      lineOf(describeSendMessage, input),
      runs(sendMessage, input, there),
    ]);
    assert.match(line, /^This will be refused: /u);
    assert.match(line, why);
    assert.match(String(failure?.message), why);
    assert.deepEqual(sent, []);
  }
});

test("what the call cannot show is refused by its name: files, HTML, a forward", async () => {
  for (const extra of [
    { attachments: [] },
    { html: "<b>Hi</b>" },
    { forward_message_id: "m1" },
    { reply_all: true },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(
      untyped(sendMessage),
      { ...MAIL, ...extra },
      there
    );
    const [name = ""] = Object.keys(extra);
    assert.match(String(failure?.message), new RegExp(`no field ${name}`, "u"));
    assert.deepEqual(sent, []);
  }
});

/** Sends the mail while its sends, and its reads of the one answered, meet these. */
const sendMeeting = async (
  sends: readonly Meets[],
  { input = MAIL, looks = [] }: { input?: typeof MAIL; looks?: Meets[] } = {}
) => {
  const { intercept, steps } = sendsMeet(sends, looks);
  const worker = gmail((request) => ok(there(request)), { intercept });
  const result = await worker.run(once(sendMessage, input));
  return {
    message: result._tag === "Failure" ? result.failure.message : "",
    result,
    steps,
    went: worker.sent.filter(({ method }) => method !== "GET").length,
  };
};

test("a mail whose answer was lost is never sent again, and one that never started is", async () => {
  const lost = await sendMeeting(["lost"]);
  assert.match(lost.message, /under Sent in Gmail/u);
  assert.deepEqual([lost.steps, lost.went], [["look", "send"], 1]);
  const never = await sendMeeting(["never", "never"]);
  assert.equal(never.result._tag, "Success");
  assert.deepEqual(
    [never.steps, never.went],
    [["look", "send", "look", "send", "look", "send"], 1]
  );
  const given = await sendMeeting(["never", "never", "never", "never"]);
  assert.match(given.message, /nothing was sent/u);
  assert.deepEqual([given.steps.length, given.went], [6, 0]);
});

test("connect not knowing Gmail yet took nothing, so the mail is sent once it does", async () => {
  for (const unknownAt of [1, 2]) {
    let asked = 0;
    const { run, sent } = gmail((request) => ok(there(request)), {
      knowsNoGmail: () => {
        asked += 1;
        return asked === unknownAt;
      },
    });
    // oxlint-disable-next-line no-await-in-loop -- each spends an approval of the one gate.
    const result = await run(once(sendMessage, MAIL));
    assert.ok(result._tag === "Success", String(result));
    assert.equal(sent.filter(({ method }) => method !== "GET").length, 1);
  }
});

test("a name in quotes counts as one person, among many too", async () => {
  const quoted = '"Lovelace, Ada" <ada@example.com>';
  const to = Array.from({ length: 40 }, (_, at) => `person${at}@example.com`);
  const [one = "", many = ""] = await linesOf(describeSendMessage, [
    { ...MAIL, to: [quoted] },
    { ...MAIL, to: [quoted, ...to] },
  ]);
  assert.match(one, /to "Lovelace, Ada <ada@example\.com>"/u);
  assert.match(many, /^41 people\. /u);
  const { changes } = await allowed(
    sendMessage,
    { ...MAIL, to: [quoted] },
    there
  );
  assert.ok(mailIn(changes[0]).lines.includes(`To: ${quoted}`));
});

test("an answer is not sent when the mail it answers cannot be read", async () => {
  const { message, steps, went } = await sendMeeting([], {
    input: ANSWER,
    looks: ["goes", "lost"],
  });
  assert.notEqual(message, "");
  assert.deepEqual([steps, went], [["look", "look"], 0]);
});

test("only an end nobody can tell says to look under Sent first", async () => {
  for (const [answer, tag, isOpen] of [
    [refused(302, "Found"), "ServiceRefused", true],
    [refused(503, "Backend Error"), "ServiceRefused", true],
    [ok({ unexpected: true }), "UnexpectedAnswer", true],
    [refused(400, "Invalid To header"), "ServiceRefused", false],
    [refused(404, "Not Found"), "ServiceRefused", false],
  ] as const) {
    const { run, sent } = gmail((request) =>
      request.method === "GET" ? ok(there(request)) : answer
    );
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const result = await run(once(sendMessage, MAIL));
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, tag);
    assert.equal(
      /look for it under Sent in Gmail before sending it again/u.test(
        result.failure.message
      ),
      isOpen,
      result.failure.message
    );
    assert.equal(sent.filter(({ method }) => method !== "GET").length, 1);
  }
});

test("a mail to many is counted, and those outside are named first", async () => {
  const to = Array.from({ length: 40 }, (_, at) => `person${at}@example.com`);
  const line = await lineOf(describeSendMessage, {
    ...MAIL,
    to: [...to, "zoe@example.org"],
  });
  assert.match(line, /^41 people\. 40 at example\.com, 1 elsewhere\./u);
  assert.match(line, /people "zoe@example\.org"/u);
});
