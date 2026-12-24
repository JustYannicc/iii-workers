// Spam: refused by the functions that run, in every way it can be written, and reported by the one
// that asks, once the person approved it and the mail is from whom they read.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  AsksFirst,
  describeReportSpam,
  FieldNotTaken,
  modifyMessages,
  modifyThreads,
  NotWhatWasApproved,
  reportSpam,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs, untyped } from "./approvals.ts";
import { gmail, ok } from "./harness.ts";

const ME = "/gmail/v1/users/me";

const LABELS = {
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "SPAM", name: "SPAM", type: "system" },
    { id: "Label_7", name: "Spam reports", type: "user" },
  ],
};

const mail = (id: string, from?: string) => ({
  id,
  payload: {
    headers: from === undefined ? [] : [{ name: "From", value: from }],
  },
  threadId: "t1",
});

const MAILS = new Map([
  ["m1", mail("m1", "Ada <Ada@example.com>")],
  ["m2", mail("m2", "bo@example.com")],
  ["m3", mail("m3")],
  ["m4", mail("m4", "Ada <ada@example.com>, Bo <bo@example.com>")],
]);

const there = ({ method, path }: Sent) => {
  if (method !== "GET") {
    return {};
  }
  if (path === `${ME}/labels`) {
    return LABELS;
  }
  if (path === `${ME}/threads/t1`) {
    return { id: "t1", messages: [...MAILS.values()].slice(0, 2) };
  }
  if (path === `${ME}/threads/t2`) {
    return { id: "t2" };
  }
  return MAILS.get(path.slice(`${ME}/messages/`.length));
};

test("Spam is left to the function that asks, however it is written, and nothing is changed", async () => {
  for (const asked of [
    { spam: true },
    { spam: true, trash: true },
    { add_labels: ["SPAM"] },
    { add_labels: ["spam"] },
    { add_labels: ["Spam reports", "Spam"], archive: true },
  ]) {
    for (const contract of [modifyMessages, modifyThreads]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const { changes, failure } = await runs(
        contract,
        { ids: ["m1"], ...asked },
        there
      );
      assert.ok(failure instanceof AsksFirst, JSON.stringify(asked));
      assert.equal(failure.function_id, "gmail::spam::report");
      assert.deepEqual(changes, [], JSON.stringify(asked));
    }
  }
});

test("a label of the person's own that only begins so is still added, and Spam still taken off", async () => {
  const { changes, failure } = await runs(
    modifyMessages,
    { add_labels: ["Spam reports"], ids: ["m1"], remove_labels: ["spam"] },
    there
  );
  assert.equal(failure, undefined);
  assert.deepEqual(
    changes.map(({ body }) => body),
    [{ addLabelIds: ["Label_7"], ids: ["m1"], removeLabelIds: ["SPAM"] }]
  );
});

test("a few are reported once they are from whom the person read", async () => {
  const { changes, result } = await allowed(
    reportSpam,
    {
      message_ids: ["m1", "m3"],
      senders: ["ada@example.com", "bo@example.com", "unknown"],
      thread_ids: ["t1"],
    },
    there
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    message_ids: ["m1", "m3", "m2"],
    not_changed: [],
    thread_ids: ["t1"],
    unknown: [],
  });
  const spam = { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] };
  assert.deepEqual(
    changes.map(({ body, path }) => [path, body]),
    [
      // The mails just read, never the conversation: one that came since stays.
      [`${ME}/messages/batchModify`, { ids: ["m1", "m3", "m2"], ...spam }],
    ]
  );
});

test("a draft in a conversation is not reported, nor is its sender one", async () => {
  const { changes, result } = await allowed(
    reportSpam,
    { senders: ["ada@example.com"], thread_ids: ["t9"] },
    () => ({
      id: "t9",
      messages: [
        ["m1", "ada@example.com", "INBOX"],
        ["m2", "bo@example.com", "DRAFT"],
      ].map(([id = "", value = "", label = ""]) => ({
        id,
        labelIds: [label],
        payload: { headers: [{ name: "From", value }] },
        threadId: "t9",
      })),
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.message_ids, ["m1"]);
  assert.equal(changes.length, 1);
});

test("other senders than the person read change nothing", async () => {
  for (const input of [
    { message_ids: ["m1"], senders: ["bo@example.com"] },
    { message_ids: ["m1"], senders: ["ada@example.com", "bo@example.com"] },
    { message_ids: ["m1", "m2"], senders: ["ada@example.com"] },
    { message_ids: ["m3"], senders: ["ada@example.com"] },
    // Two senders in one From: neither alone is all of it.
    { message_ids: ["m4"], senders: ["ada@example.com"] },
    { senders: ["ada@example.com"], thread_ids: ["t1"] },
    // A conversation Gmail answers without its messages.
    { senders: ["unknown"], thread_ids: ["t2"] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(reportSpam, input, there);
    assert.ok(
      failure instanceof NotWhatWasApproved,
      JSON.stringify([input, failure])
    );
    assert.doesNotMatch(failure.message, /example/u);
    assert.deepEqual(changes, []);
  }
});

test("a mail that is not there changes nothing", async () => {
  const { changes, failure } = await allowed(
    reportSpam,
    { message_ids: ["m9"], senders: ["ada@example.com"] },
    there
  );
  assert.equal(failure?._tag, "ServiceRefused");
  assert.deepEqual(changes, []);
});

const many = Array.from({ length: 6 }, (_, at) => `m${at}`);

test("many are reported by their number, without a look at each", async () => {
  const { changes, result } = await allowed(
    reportSpam,
    { message_ids: many },
    there
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(changes.length, 1);
  assert.equal(
    await lineOf(describeReportSpam, { account: "work", message_ids: many }),
    'Report 6 mails as spam, from senders this does not name. Google gets a copy, files too, and it goes to Spam; later mail from the same senders may too. As account "work"'
  );
});

test("drafts are left out of many conversations too", async () => {
  const threads = Array.from({ length: 6 }, (_, at) => `c${at}`);
  const { changes, result } = await allowed(
    reportSpam,
    { message_ids: ["m1"], thread_ids: threads },
    ({ method, path }) => {
      const id = path.slice(-2);
      return method === "GET"
        ? {
            id,
            messages: [
              { id: `a${id}`, labelIds: ["INBOX"], threadId: id },
              { id: `b${id}`, labelIds: ["DRAFT"], threadId: id },
            ],
          }
        : {};
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const ids = ["m1", ...threads.map((id) => `a${id}`)];
  assert.deepEqual(result.success.message_ids, ids);
  assert.deepEqual(
    changes.map(({ body, path }) => [path, body]),
    [
      [
        `${ME}/messages/batchModify`,
        { addLabelIds: ["SPAM"], ids, removeLabelIds: ["INBOX"] },
      ],
    ]
  );
});

test("of more than a request takes, the answer says which were reported", async () => {
  const message_ids = Array.from({ length: 1000 }, (_, at) => `m${at}`);
  const threads = ["t1"];
  const { changes, result } = await allowed(
    reportSpam,
    { message_ids, thread_ids: threads },
    ({ body, method }) => {
      if (method === "GET") {
        return {
          id: "t1",
          messages: [{ id: "last", labelIds: ["INBOX"], threadId: "t1" }],
        };
      }
      // The second request is not answered with anything Gmail would say: there is no such path.
      return JSON.stringify(body).includes('"last"') ? undefined : {};
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(changes.length, 2);
  assert.deepEqual(result.success, {
    message_ids,
    not_changed: [{ failure: "ServiceRefused", id: "last" }],
    thread_ids: threads,
    unknown: [],
  });
});

test("the line says how many, from whom, and that Google gets a copy", async () => {
  assert.equal(
    await lineOf(describeReportSpam, {
      message_ids: ["m1"],
      senders: ["ada@example.com", "bo@example.com"],
      thread_ids: ["t1"],
    }),
    'Report 1 mail and 1 whole conversation as spam, from "ada@example.com", "bo@example.com". Google gets a copy, files too, and it goes to Spam; later mail from the same senders may too. As default account'
  );
});

test("senders are named for a few and only then, and none is left out of the line", async () => {
  const { run, sent } = gmail(() => ok({}));
  const long = Array.from(
    { length: 5 },
    (_, at) => `${"newsletter-".repeat(5)}${at}@example.com`
  );
  for (const input of [
    {},
    { senders: ["ada@example.com"] },
    { message_ids: ["m1"] },
    { message_ids: ["m1", "m1"], senders: ["ada@example.com"] },
    { message_ids: many, senders: ["ada@example.com"] },
    { message_ids: many.slice(0, 5), senders: long },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(call(reportSpam, input));
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "CallFailed",
      JSON.stringify([input, result])
    );
  }
  assert.deepEqual(sent, []);
});

test("without the person's approval nothing is read or sent", async () => {
  const { failure, sent } = await denied(
    reportSpam,
    { message_ids: ["m1"], senders: ["ada@example.com"] },
    there
  );
  assert.ok(failure instanceof NeedsPersonApproval);
  assert.deepEqual(sent, []);
});

test("a field it does not take is refused by its name", async () => {
  const { changes, failure } = await allowed(
    untyped(reportSpam),
    { message_ids: ["m1"], senders: ["ada@example.com"], trash: true },
    there
  );
  assert.ok(failure instanceof FieldNotTaken, JSON.stringify(failure));
  assert.deepEqual(failure.fields, ["trash"]);
  assert.deepEqual(changes, []);
});

test("each look before a report goes to its exact path", async () => {
  const { sent } = await allowed(
    reportSpam,
    {
      account: "work",
      message_ids: ["m1"],
      senders: ["ada@example.com", "bo@example.com"],
      thread_ids: ["t1"],
    },
    there
  );
  assert.deepEqual(sent.map(wentTo).toSorted(), [
    `GET ${ME}/messages/m1?format=metadata&metadataHeaders=From`,
    `GET ${ME}/threads/t1?format=metadata&metadataHeaders=From`,
    `POST ${ME}/messages/batchModify`,
  ]);
});
