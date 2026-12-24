// What Google's own pages say follows from a call is in the line the person reads, with a setting on
// and off, and no more than they say. The page of each is beside its line in src/.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeCheckMailFrom,
  describeCreateAnyFilter,
  describeCreateCseIdentity,
  describeCreateDelegate,
  describeCreateForwardingAddress,
  describeCreateSendAs,
  describeDeleteForwardingAddress,
  describeImportMessage,
  describeReportPhishing,
  describeReportSpam,
  describeStartWatch,
  describeUnsubscribe,
  describeUpdateAnyImap,
  describeUpdateAnyPop,
  describeUpdateAutoForwarding,
  describeUpdateSendAs,
  describeUpdateVacation,
} from "../src/contracts.ts";
import { lineOf, linesOf } from "./approvals.ts";
import { b64 } from "./harness.ts";

const LONG = "Plants for the winter. ".repeat(12);

/** Each line in order, its account aside. */
const saidOf = async (...asked: Parameters<typeof linesOf>) => {
  const lines = await linesOf(...asked);
  return lines.map((line) => line.replace(/\. As default account$/u, ""));
};

test("a vacation reply says whom it reaches, until when, and which text goes out", async () => {
  const back = { enableAutoReply: true, responseBodyPlainText: "Back soon" };
  const [plain, both, few, off, empty, wrong] = await linesOf(
    describeUpdateVacation,
    [
      back,
      { ...back, responseBodyHtml: "<b>Away</b>" },
      {
        ...back,
        endTime: "1798700000000",
        responseBodyPlainText: LONG,
        responseSubject: LONG,
        restrictToContacts: true,
        restrictToDomain: true,
        startTime: "1798600000000",
      },
      { ...back, enableAutoReply: false },
      {},
      { ...back, endTime: "1798600000000", startTime: "1798700000000" },
    ]
  );
  assert.equal(
    plain,
    'Answer whoever writes, by itself: text "Back soon", a signature, if one is set, below it, with NO END until it is turned off. It replaces the whole vacation reply set now. As default account'
  );
  assert.match(both ?? "", /text \(NOT used beside HTML\) "Back soon", HTML/u);
  assert.match(
    few ?? "",
    /^Answer mail by itself: only contacts, only the own domain \(Workspace\), subject .* until 2026-12-31/u
  );
  assert.doesNotMatch(few ?? "", /NO END/u);
  assert.match(off ?? "", /turned OFF: text "Back soon"\. It replaces/u);
  assert.match(empty ?? "", /turned OFF: nothing in it\./u);
  assert.match(wrong ?? "", /REFUSED.*ends before it starts/u);
});

test("IMAP and POP say what goes, on, off and not said", async () => {
  const expungeBehavior = "deleteForever" as const;
  const imap = await linesOf(describeUpdateAnyImap, [
    { enabled: true, expungeBehavior },
    { enabled: false, expungeBehavior },
    { expungeBehavior },
  ]);
  assert.match(
    imap[0] ?? "",
    /^IMAP: from now on mail that a mail program deletes from the last folder it is in is gone FOR GOOD, .* IMAP on\./u
  );
  assert.match(
    imap[1] ?? "",
    /^Turn IMAP OFF \(Workspace only\)\. Where it is on, mail/u
  );
  assert.match(imap[2] ?? "", /does not say whether IMAP stays on/u);
  const full = await lineOf(describeUpdateAnyImap, {
    account: "a-long-name-of-thirty-two-letters".slice(0, 32),
    autoExpunge: false,
    enabled: false,
    expungeBehavior,
    maxFolderSize: 10_000,
  });
  assert.match(full, /gone FOR GOOD\. .*at most 10000 mails a folder/u);
  const disposition = "trash" as const;
  const pop = await linesOf(describeUpdateAnyPop, [
    { accessWindow: "allMail", disposition },
    { accessWindow: "disabled", disposition },
    { disposition },
  ]);
  assert.match(
    pop[0] ?? "",
    /^POP: from now on every mail a mail program fetches, sent ones too, goes to the BIN, .* ALL mail, old mail too/u
  );
  assert.match(
    pop[1] ?? "",
    /^Turn POP OFF\. Once it is on again, every mail/u
  );
  assert.match(pop[2] ?? "", /does not say whether POP stays on/u);
});

test("a filter says what Gmail's own labels do", async () => {
  assert.deepEqual(
    await saidOf(describeCreateAnyFilter, [
      { add_labels: ["TRASH"], from: "ada" },
      { add_labels: ["Spam", "Receipts"], from: "ada" },
      {
        forward: "cy@example.com",
        from: "ada",
        remove_labels: ["SPAM", "INBOX", "UNREAD", "Receipts"],
      },
    ]),
    [
      'From now on, for mail from "ada": put it in the BIN, gone after 30 days',
      'From now on, for mail from "ada": put it in SPAM, put it in "Receipts"',
      'From now on, for mail from "ada": FORWARD it to "cy@example.com", NEVER as spam, skip the inbox, mark it read, take it out of "Receipts"',
    ]
  );
});

test("forwarding all mail says to whom, what is left out and what goes on", async () => {
  const emailAddress = "cy@example.com";
  const [on, off, nobody, open] = await linesOf(describeUpdateAutoForwarding, [
    { disposition: "trash", emailAddress, enabled: true },
    { disposition: "trash", enabled: false },
    { enabled: true },
    { disposition: "dispositionUnspecified", emailAddress, enabled: true },
  ]);
  assert.equal(
    on,
    'FORWARD ALL new mail but spam to "cy@example.com", put in the BIN here, gone after 30 days. As default account'
  );
  assert.equal(
    off,
    "Stop forwarding all new mail. Filters that forward still do, set for later: put in the BIN here, gone after 30 days. As default account"
  );
  assert.match(nobody ?? "", /REFUSED.*to whom/u);
  assert.match(open ?? "", /REFUSED.*leaves open/u);
});

test("what Google does with an address depends on whose it is, so the line says may", async () => {
  const forwardingEmail = "cy@example.com";
  assert.match(
    await lineOf(describeCreateForwardingAddress, { forwardingEmail }),
    /nothing is forwarded yet\. Google may mail that address/u
  );
  assert.match(
    await lineOf(describeDeleteForwardingAddress, { forwardingEmail }),
    /what is forwarded there may stop, and it has to be confirmed again/u
  );
  assert.match(
    await lineOf(describeCreateDelegate, { delegateEmail: forwardingEmail }),
    /ALL mail of the account, and maybe see and add contacts\. Google may invite them first/u
  );
  assert.match(
    await lineOf(describeCreateSendAs, { sendAsEmail: forwardingEmail }),
    /Google may mail it to confirm, whoever gets such mail may see the account's own address too/u
  );
});

test("the account's own address says what its settings reach", async () => {
  const sendAsEmail = "bo@example.com";
  assert.deepEqual(
    await saidOf(describeUpdateSendAs, [
      { isDefault: true, sendAsEmail },
      { sendAsEmail, treatAsAlias: true },
      { displayName: "", sendAsEmail },
    ]),
    [
      'For mail sent from "bo@example.com": send from it unless told otherwise, vacation replies too',
      'For mail sent from "bo@example.com": an alias, which only counts for an added address',
      'For mail sent from "bo@example.com": NO name',
    ]
  );
});

test("a report says that the files go too, and what may follow, where there is room", async () => {
  assert.equal(
    await lineOf(describeReportPhishing, { message_id: "m1" }),
    'Report the mail "m1" to Google as phishing: Google gets a copy, files too, and it may go to Spam. As default account'
  );
  const people = Array.from(
    { length: 5 },
    (_, at) => `somebody.${at}@example.com`
  );
  const line = await lineOf(describeReportSpam, {
    message_ids: people.map((_, at) => `m${at}`),
    senders: people,
  });
  assert.match(
    line,
    /Google gets a copy, files too, and it goes to Spam\. As/u
  );
  for (const each of people) {
    assert.ok(line.includes(each), line);
  }
});

test("a line says may in its short form too, and no empty list", async () => {
  const raw = b64(
    `From: ada@example.com\r\nTo: bo@example.com\r\nSubject: Hi\r\n\r\n${LONG}`
  );
  assert.match(
    await lineOf(describeImportMessage, {
      labels: ["INBOX"],
      never_mark_spam: true,
      process_for_calendar: true,
      raw,
    }),
    /filters may act on it/u
  );
  const topicName = "projects/demo/topics/mail";
  assert.doesNotMatch(
    await lineOf(describeStartWatch, { labels: [], topicName }),
    /Labels/u
  );
});

test("unsubscribing is asking, and Gmail fetches no new mailbox", async () => {
  assert.match(
    await lineOf(describeUnsubscribe, {
      body: "unsubscribe",
      from: "news@example.com",
      message_id: "m1",
      subject: "leave",
      to: ["leave@example.com"],
    }),
    /^Ask to be taken off a mailing list of "news@example\.com": .* may take days/u
  );
  assert.match(
    await lineOf(describeCheckMailFrom, {
      address: "bo@example.org",
      password: "secret://OTHER_MAILBOX",
      port: 995,
      server: "pop.example.org",
      username: "bo",
    }),
    /Gmail takes no new ones/u
  );
});

test("a new identity says who sees its certificate, with key pairs of a real length too", async () => {
  const said = await lineOf(describeCreateCseIdentity, {
    emailAddress: "somebody.longer@example.com",
    kept_at: ["https://keys.example.com/v1/kacls"],
    signAndEncryptKeyPairs: {
      encryptionKeyPairId: `ANe1Bmi${"b".repeat(20)}`,
      signingKeyPairId: `ANe1Bmi${"a".repeat(20)}`,
    },
  });
  assert.match(
    said,
    /Its holder reads that mail; colleagues see its certificate\. As/u
  );
});
