// A setting is changed as a whole at Gmail, so what a call leaves out goes along as it is now: the
// person reads all of what it will be, and first of all when more people would get a reply.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import {
  describeUpdateAnyImap,
  describeUpdateAnyPop,
  describeUpdateVacation,
  NotWhatWasApproved,
  updateAnyImap,
  updateAnyPop,
  updateVacation,
} from "../src/contracts.ts";
import { allowed, lineOf, linesOf, runs } from "./approvals.ts";

const LONG = "Plants for the winter. ".repeat(12);
const REPLY = {
  enableAutoReply: true,
  endTime: "1799204400000",
  responseBodyPlainText: "Back soon",
  responseSubject: "Away",
  restrictToContacts: true,
  restrictToDomain: true,
  startTime: "1798599600000",
};
const OPEN = {
  enableAutoReply: true,
  responseBodyPlainText: "Back soon",
  restrictToContacts: false,
  restrictToDomain: false,
};

type Json = typeof Schema.Json.Type;
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
/** Gmail with a setting as it is now, and an echo of what is sent. */
const gmailWith =
  (now: Json) =>
  ({ body, method }: Sent) =>
    method === "GET" ? now : jsonOf(body);

test("what a vacation reply keeps is in the line and goes to Gmail", async () => {
  const input = { now: REPLY, responseBodyPlainText: "At sea" };
  const { changes, result } = await allowed(
    updateVacation,
    input,
    gmailWith(REPLY)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(changes[0]?.body, {
    ...REPLY,
    responseBodyPlainText: "At sea",
  });
  assert.deepEqual(result.success.before, REPLY);
  assert.equal(
    await lineOf(describeUpdateVacation, input),
    'Answer mail by itself: only contacts, only the own domain (if Workspace), subject "Away", text "At sea", a signature, if one is set, below it, from 2026-12-30T03:00Z, until 2027-01-06T03:00Z. That is the whole reply after the change. As default account'
  );
});

test("a reply that would reach more people than now says so before anything else", async () => {
  const lines = await linesOf(describeUpdateVacation, [
    { now: REPLY, restrictToContacts: false },
    { now: REPLY, restrictToDomain: false },
    { endTime: null, now: REPLY },
    { endTime: "1799204500000", now: REPLY },
    { now: REPLY, startTime: null },
    { now: REPLY, startTime: "1798599500000" },
    // One limit for the other lets others in.
    {
      now: { ...REPLY, restrictToDomain: false },
      restrictToContacts: false,
      restrictToDomain: true,
    },
  ]);
  for (const line of lines) {
    assert.match(line, /^REACHES MORE(?: than now)?: Answer/u);
  }
  assert.match(lines[2] ?? "", /NO END/u);
  const { restrictToContacts: _, ...unsaid } = REPLY;
  const [maybe, on, ...fewer] = await linesOf(describeUpdateVacation, [
    { now: unsaid, restrictToContacts: false },
    { enableAutoReply: true, now: { ...REPLY, enableAutoReply: false } },
    { now: OPEN, restrictToContacts: true },
    { endTime: "1799204400000", now: OPEN },
    { endTime: "1799204300000", now: REPLY },
    { now: REPLY, responseSubject: "Gone" },
  ]);
  assert.match(maybe ?? "", /^MAY REACH MORE/u);
  assert.match(on ?? "", /^Turn ON: Answer mail by itself: only contacts/u);
  for (const line of fewer) {
    assert.match(line, /^Answer/u);
  }
  assert.match(
    await lineOf(describeUpdateVacation, {
      enableAutoReply: false,
      now: REPLY,
    }),
    /^Set the vacation reply, turned OFF: only contacts/u
  );
});

test("a full vacation reply fits with all it keeps, and drops nobody it reaches", async () => {
  const now = {
    enableAutoReply: true,
    endTime: "1799204400000",
    responseBodyHtml: `<p>${LONG}</p>`,
    responseBodyPlainText: LONG,
    responseSubject: "Away until January, back after the holidays",
    restrictToContacts: true,
    restrictToDomain: true,
    startTime: "1798599600000",
  };
  for (const account of [
    "ada-lovelace-at-example-com",
    "a-long-name-of-thirty-two-letter",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one account after the other.
    const lines = await linesOf(describeUpdateVacation, [
      { account, now, responseSubject: LONG },
      { account, endTime: null, now },
      { account, endTime: "1799290800000", now },
      {
        account,
        enableAutoReply: true,
        now: { ...now, enableAutoReply: false },
      },
      { account, now, restrictToContacts: false },
      { account, now, restrictToContacts: false, restrictToDomain: false },
    ]);
    for (const line of lines) {
      assert.ok(line.length <= 256, line);
      assert.match(line, /only contacts/u);
      assert.match(line, /(?:the own|any) domain/u);
      assert.match(line, /UNUSED.*HTML "<p>.*signature if set/u);
    }
  }
});

test("a time is one, or null: what nobody could say the meaning of is refused", async () => {
  const lines = await linesOf(describeUpdateVacation, [
    ...["0", "-1", "", "abc", "1e3", "01", " 1799204400000"].flatMap((time) => [
      { endTime: time, now: REPLY },
      { now: REPLY, startTime: time },
    ]),
    { now: { ...REPLY, endTime: "0" }, responseSubject: "Gone" },
  ]);
  for (const line of lines) {
    assert.match(line, /REFUSED.*a time is a number of milliseconds/u);
  }
});

test("a reply nobody could say the reach of, or that would not go out, is refused", async () => {
  const lines = await linesOf(describeUpdateVacation, [
    { now: { enableAutoReply: true }, responseSubject: "Away" },
    { now: {}, responseSubject: "Away" },
    { now: REPLY },
    { endTime: "1798599500000", now: REPLY },
    { enableAutoReply: true, now: { ...OPEN, responseBodyPlainText: "" } },
    {
      now: { ...OPEN, responseBodyHtml: "<p>a</p>" },
      responseBodyPlainText: "b",
    },
  ]);
  for (const [at, why] of [
    /restrictToContacts, restrictToDomain is now.*give it too/u,
    /enableAutoReply, restrictToContacts, restrictToDomain/u,
    /it changes nothing/u,
    /ends before it starts/u,
    /needs a subject or a text/u,
    /give responseBodyHtml too/u,
  ].entries()) {
    assert.match(lines[at] ?? "", /^This will be REFUSED/u);
    assert.match(lines[at] ?? "", why);
  }
  const { failure, sent } = await runs(
    updateVacation,
    { now: { enableAutoReply: true }, responseSubject: "Away" },
    gmailWith({ enableAutoReply: true })
  );
  assert.equal(failure?._tag, "CallFailed");
  assert.deepEqual(sent, []);
});

const IMAP = {
  autoExpunge: false,
  enabled: true,
  expungeBehavior: "archive",
  maxFolderSize: 10_000,
} as const;
const POP = { accessWindow: "fromNowOn", disposition: "archive" } as const;
const expungeBehavior = "deleteForever" as const;
const disposition = "trash" as const;

test("IMAP and POP say what goes, on and off, and send what stays along", async () => {
  const imap = await allowed(
    updateAnyImap,
    { expungeBehavior, now: IMAP },
    gmailWith(IMAP)
  );
  assert.deepEqual(imap.changes[0]?.body, { ...IMAP, expungeBehavior });
  const pop = await allowed(
    updateAnyPop,
    { disposition, now: POP },
    gmailWith(POP)
  );
  assert.deepEqual(pop.changes[0]?.body, { ...POP, disposition });
  const [stays, off, on, open] = await linesOf(describeUpdateAnyImap, [
    { expungeBehavior, now: IMAP },
    {
      account: "a-long-name-of-thirty-two-letter",
      enabled: false,
      expungeBehavior,
      now: IMAP,
    },
    { enabled: true, expungeBehavior, now: { ...IMAP, enabled: false } },
    { expungeBehavior, now: { enabled: true } },
  ]);
  assert.match(
    stays ?? "",
    /^IMAP: from now on mail that a mail program deletes from the last folder it is in is gone FOR GOOD, not in the bin\. IMAP on, .* at most 10000 mails a folder\. As/u
  );
  assert.match(
    off ?? "",
    /^Turn IMAP OFF \(Workspace only\)\. Where it is on, mail .* gone FOR GOOD.* at most 10000/u
  );
  assert.match(on ?? "", /Turns IMAP ON/u);
  assert.match(open ?? "", /REFUSED.*autoExpunge, maxFolderSize is now/u);
  const lines = await linesOf(describeUpdateAnyPop, [
    { disposition, now: POP },
    { accessWindow: "disabled", disposition, now: POP },
    {
      accessWindow: "allMail",
      disposition,
      now: { ...POP, accessWindow: "disabled" },
    },
    { disposition, now: { disposition: "archive" } },
  ]);
  assert.match(
    lines[0] ?? "",
    /^POP: from now on every mail a mail program fetches, sent ones too, goes to the BIN, .* A program fetches new mail only\. As/u
  );
  assert.match(
    lines[1] ?? "",
    /^Turn POP OFF\. Once it is on again, every mail/u
  );
  assert.match(
    lines[2] ?? "",
    /^Turn POP ON: from now on.* ALL mail, old mail too/u
  );
  assert.match(lines[3] ?? "", /REFUSED.*accessWindow is now/u);
});

test("a setting that changed since the person read it is left as it is", async () => {
  const none = gmailWith({ ...REPLY, restrictToContacts: false });
  const refusals = [
    await allowed(
      updateVacation,
      { now: REPLY, responseSubject: "Gone" },
      none
    ),
    await allowed(
      updateAnyImap,
      { expungeBehavior, now: IMAP },
      gmailWith({ ...IMAP, enabled: false })
    ),
    await allowed(
      updateAnyPop,
      { disposition, now: POP },
      gmailWith({ ...POP, accessWindow: "allMail" })
    ),
  ];
  for (const { changes, failure } of refusals) {
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.equal(failure.reason, "other_setting");
    assert.deepEqual(changes, []);
  }
});
