// The line shows how a draft begins. The person approves all of it.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  createScheduled,
  describeCreateScheduled,
  describeSendDraft,
  getDraft,
  NotWhatWasApproved,
  sendDraft,
} from "../src/contracts.ts";
import { scheduleJournal } from "../src/rows.ts";
import { sendNow } from "../src/scheduled-send.ts";
import { allowedUnseen, lineOf, runs } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { b64, gmail, ok } from "./harness.ts";

const AT = "2026-12-26T08:00:00+01:00";
const LONG = `${"First line".repeat(4999)}last words`;
const bytes = (answer: typeof getDraft.output.Type) =>
  Buffer.byteLength(JSON.stringify(answer));

test("the whole 50,000 characters go into the call once, and can be sent", async () => {
  const { run, sent, eventOf } = gmail(({ method }) =>
    method === "GET"
      ? ok(draftOf({ text: LONG }))
      : ok({ id: "m10", threadId: "t9" })
  );
  const read = await run(call(getDraft, { id: "r1" }));
  assert.ok(read._tag === "Success");
  const { sendable, message } = read.success;
  assert.ok(sendable);
  assert.deepEqual(sendable, { ...SENDABLE, text: LONG });
  assert.equal(message.text, LONG.slice(0, 500));
  assert.equal(message.truncated, true);
  assert.ok(bytes(read.success) <= 80_000);
  const sentMail = await run(once(sendDraft, { ...sendable, id: "r1" }));
  assert.ok(sentMail._tag === "Success");
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "GET", "POST"]
  );
  for (const event of await Promise.all([
    eventOf(getDraft.id),
    eventOf(sendDraft.id),
  ])) {
    assert.doesNotMatch(JSON.stringify(event), /last words|First line/u);
  }
});

test("one more character leaves the draft for the person to send in Gmail", async () => {
  const { run } = gmail(() => ok(draftOf({ text: `${LONG}!` })));
  const read = await run(call(getDraft, { id: "r1" }));
  assert.ok(read._tag === "Success");
  assert.equal(read.success.not_sendable, "text_too_long");
  assert.equal(read.success.sendable, null);
  assert.equal(read.success.message.text, LONG.slice(0, 20_000));
  assert.equal(read.success.message.truncated, true);
});

test("an oversized send fails without repeating the text", async () => {
  const { failure, sent } = await runs(
    sendDraft,
    { ...SENDABLE, id: "r1", text: `${LONG}!` },
    () => draftOf()
  );
  assert.match(String(failure?.message), /longer than 50000 characters/u);
  assert.doesNotMatch(String(failure?.message), /last words|First line/u);
  assert.deepEqual(sent, []);
});

test("a change to the last letter alone stops an approved send", async () => {
  // Same message id, size and opening, even though Gmail normally changes the id too.
  const changed = draftOf({ text: `${LONG.slice(0, -1)}!` });
  const { run, sent, eventOf } = gmail(() => ok(changed));
  const result = await run(
    once(sendDraft, { ...SENDABLE, id: "r1", text: LONG })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
  assert.doesNotMatch(
    JSON.stringify([
      result.failure.message,
      result.failure,
      await eventOf(sendDraft.id),
    ]),
    /last word|First line/u
  );
});

test.each([14, 230, 5000])(
  "scheduling %i characters needs an approval of the whole call",
  async (length) => {
    const text = "x".repeat(length);
    const { failure, sent } = await allowedUnseen(
      createScheduled,
      {
        ...SENDABLE,
        account: "work",
        id: "r1",
        send_at: AT,
        text,
      },
      () => draftOf({ text })
    );
    assert.ok(failure instanceof NeedsPersonApproval);
    assert.equal(failure.reason, "not_shown_in_full");
    assert.deepEqual(sent, []);
  }
);

test("a draft line still counts the whole text without counting links from a partial text", async () => {
  const text = `${"See you. ".repeat(12)}https://example.com/ ${"x".repeat(1000)}`;
  const input = { ...SENDABLE, id: "r1", text };
  const now = await lineOf(describeSendDraft, input);
  const later = await lineOf(describeCreateScheduled, {
    ...input,
    account: "work",
    send_at: AT,
  });
  for (const line of [now, later]) {
    assert.match(line, /^Send "See you.*…" \(1129 characters\)/u);
    assert.doesNotMatch(line, /link follows/u);
  }
});

test("a scheduled send from before the text limit still goes by the approved message id", async () => {
  const { run, state, sent } = gmail(({ method }) =>
    method === "GET"
      ? ok(draftOf({ text: `${LONG}!` }))
      : ok({ id: "m10", threadId: "t9" })
  );
  const payload = { account: "work", draft_id: "r1", id: "s1", send_at: AT };
  state("state::set", {
    key: payload.id,
    scope: "gmail.scheduled",
    value: {
      ...payload,
      draft_message_id: "m9",
      scheduled_at: AT,
      status: "sending",
    },
  });
  const result = await run(
    sendNow(payload).pipe(Effect.provide(scheduleJournal))
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "sent");
  assert.equal(sent[0]?.query?.format, "minimal");
  assert.deepEqual(sent[1]?.body, { id: "r1" });
});

const part = (mimeType: string, text: string) => ({
  body: { data: b64(text), size: Buffer.byteLength(text) },
  mimeType,
});

const formatted = async (text: string, plain: string) => {
  const draft = draftOf();
  const html = `<p style="color:blue">${text}</p>`;
  const payload = {
    headers: draft.message.payload.headers,
    mimeType: "multipart/alternative",
    parts: [part("text/plain", plain), part("text/html", html)],
  };
  const { result } = await runs(getDraft, { id: "r1" }, () => ({
    ...draft,
    message: { ...draft.message, payload },
  }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.sendable?.formatted, true);
  assert.equal(result.success.sendable.text, text);
  assert.ok(bytes(result.success) <= 80_000);
  return result.success;
};

test("a different plain text stays readable beside the formatted text", async () => {
  const plain = "See you. ".repeat(200);
  const answer = await formatted("See you there. ".repeat(100).trim(), plain);
  assert.equal(answer.message.text, plain);
  assert.equal(answer.message.truncated, false);
  assert.notEqual(answer.html, null);
});

test("when HTML alone would overflow the answer, the formatted text stays whole", async () => {
  const answer = await formatted("植".repeat(16_000), "Plants");
  assert.equal(answer.html, null);
  assert.equal(answer.html_left_out, true);
  assert.equal(answer.message.text, "Plants");
});

test("the answer counts bytes of JSON when cutting a different plain text", async () => {
  const plain = "🌱".repeat(10_000);
  const answer = await formatted("植".repeat(9000), plain);
  assert.notEqual(answer.html, null);
  assert.equal(answer.message.truncated, true);
  assert.ok(
    answer.message.text.length > 500 && plain.startsWith(answer.message.text)
  );
  assert.ok(answer.message.text.isWellFormed());
});
