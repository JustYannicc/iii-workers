// Writing: drafts (and replies through them), sending a draft, changing messages, filters.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import type { Sent } from "connect/testing";
import { Effect, Predicate } from "effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  createDraft,
  createFilter,
  DraftNotFound,
  InvalidMessage,
  LabelNotFound,
  listDrafts,
  listFilters,
  modifyMessages,
  modifyThreads,
  NotWhatWasApproved,
  sendDraft,
  ServiceRefused,
  TooLarge,
} from "../src/contracts.ts";
import { DRAFT, draftOf, SENDABLE } from "./drafts-there.ts";
import { fromSession, once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";
import { sendsMeet } from "./not-taken.ts";
import type { Meets } from "./not-taken.ts";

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
    { sendAsEmail: "pending@example.com", verificationStatus: "pending" },
  ],
};

const ORIGINAL = {
  id: "m1",
  payload: {
    headers: [
      { name: "From", value: "Ada <ada@example.com>" },
      { name: "To", value: "bo@example.com, Cy <cy@example.com>" },
      { name: "Cc", value: "dee@example.com, bo-work@example.com" },
      { name: "Subject", value: "Plants" },
      { name: "Message-ID", value: "<m1@example.com>" },
      { name: "References", value: "<m0@example.com>" },
    ],
  },
  threadId: "t1",
};

/** A field of the draft's message a request carried. */
const draftField = (sent: Sent | undefined, field: string): unknown => {
  const message: unknown = Predicate.hasProperty(sent?.body, "message")
    ? sent.body.message
    : undefined;
  return Predicate.hasProperty(message, field) ? message[field] : undefined;
};

/** The message a request carried, as text. */
const rawOf = (sent: Sent | undefined): string => {
  const raw = draftField(sent, "raw");
  return Buffer.from(typeof raw === "string" ? raw : "", "base64url").toString(
    "utf-8"
  );
};

const headerOf = (message: string, name: string) =>
  (message.split("\r\n\r\n")[0] ?? "")
    .replaceAll("\r\n ", " ")
    .split("\r\n")
    .find((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
    ?.slice(name.length + 2) ?? null;

const routes = (request: Sent) => {
  if (request.path.endsWith("/settings/sendAs")) {
    return ok(SEND_AS);
  }
  if (request.path.endsWith("/messages/m1")) {
    return ok(ORIGINAL);
  }
  if (request.path.endsWith("/drafts") && request.method === "POST") {
    return ok({
      id: "d1",
      message: { id: "m9", labelIds: ["DRAFT"], threadId: "t1" },
    });
  }
  return refused(404, "Not Found");
};

test("a new draft: its message built here, nothing asked of Gmail but to keep it", async () => {
  const { eventOf, run, sent } = gmail(routes);
  const result = await run(
    call(createDraft, {
      body: "Hello",
      subject: "Hi",
      to: ["Ada <ada@example.com>"],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    id: "d1",
    message_id: "m9",
    thread_id: "t1",
  });
  assert.deepEqual(
    sent.map((each) => [each.method, each.path]),
    [["POST", "/gmail/v1/users/me/drafts"]]
  );
  const message = rawOf(sent[0]);
  assert.equal(headerOf(message, "To"), "Ada <ada@example.com>");
  assert.equal(headerOf(message, "Subject"), "Hi");
  assert.equal(headerOf(message, "From"), null);
  const event = await eventOf("gmail::drafts::create");
  assert.deepEqual(event?.gmail, {
    account: "personal",
    attachments: 0,
    bytes: Buffer.from(message).toString("base64url").length,
    draft_id: "d1",
    forward: false,
    message_id: "m9",
    recipients: 1,
    reply: false,
    status: 200,
  });
  assert.doesNotMatch(JSON.stringify(event), /ada@|Hello|"Hi"/u);
});

test("a reply stays in the conversation, answers the sender, and says Re: once", async () => {
  const { run, sent } = gmail(routes);
  const result = await run(
    call(createDraft, { body: "Yes", reply_to_message_id: "m1" })
  );
  assert.ok(result._tag === "Success");
  const draft = sent.find((each) => each.method === "POST");
  assert.equal(draftField(draft, "threadId"), "t1");
  const message = rawOf(draft);
  assert.equal(headerOf(message, "To"), "Ada <ada@example.com>");
  assert.equal(headerOf(message, "Cc"), null);
  assert.equal(headerOf(message, "Subject"), "Re: Plants");
  assert.equal(headerOf(message, "In-Reply-To"), "<m1@example.com>");
  assert.equal(
    headerOf(message, "References"),
    "<m0@example.com> <m1@example.com>"
  );
});

test("a reply to all leaves out every address of the account's own", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? ok({
          ...ORIGINAL,
          payload: {
            headers: ORIGINAL.payload.headers.map((each) =>
              each.name === "Subject" ? { ...each, value: "RE: Plants" } : each
            ),
          },
        })
      : routes(request)
  );
  const result = await run(
    call(createDraft, {
      body: "Yes",
      reply_all: true,
      reply_to_message_id: "m1",
    })
  );
  assert.ok(result._tag === "Success");
  const message = rawOf(sent.find((each) => each.method === "POST"));
  assert.equal(
    headerOf(message, "To"),
    "Ada <ada@example.com>, Cy <cy@example.com>"
  );
  assert.equal(headerOf(message, "Cc"), "dee@example.com");
  assert.equal(headerOf(message, "Subject"), "RE: Plants");
});

test("a reply to one's own message goes to whom it was sent", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? ok({
          ...ORIGINAL,
          payload: {
            headers: [
              { name: "From", value: "Bo <bo@example.com>" },
              { name: "To", value: "Ada <ada@example.com>" },
              { name: "Subject", value: "Plants" },
            ],
          },
        })
      : routes(request)
  );
  await run(call(createDraft, { body: "Also", reply_to_message_id: "m1" }));
  const message = rawOf(sent.find((each) => each.method === "POST"));
  assert.equal(headerOf(message, "To"), "Ada <ada@example.com>");
});

test("from must be one of the account's verified send-as addresses", async () => {
  const { eventOf, run, sent } = gmail(routes);
  const good = await run(
    call(createDraft, {
      body: "x",
      from: "bo-work@example.com",
      to: ["ada@example.com"],
    })
  );
  assert.ok(good._tag === "Success");
  assert.equal(
    headerOf(rawOf(sent.at(-1)), "From"),
    "Bo at work <bo-work@example.com>"
  );
  for (const from of ["pending@example.com", "eve@example.com"]) {
    // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own.
    const bad = await run(
      call(createDraft, { body: "x", from, to: ["ada@example.com"] })
    );
    assert.ok(bad._tag === "Failure" && bad.failure instanceof InvalidMessage);
    assert.deepEqual(bad.failure.allowed, [
      "bo@example.com",
      "bo-work@example.com",
    ]);
  }
  // What the caller wrote and the addresses allowed stay off the wide event.
  const event = await eventOf("gmail::drafts::create");
  assert.doesNotMatch(JSON.stringify(event), /@/u);
});

test.each([
  [
    "aGk=",
    "ada@example",
    "to[1] is not surely one email address: give one entry for each person",
  ],
  ["!!", "bo@example.com", "attachments[0].data is not base64"],
] as const)(
  "a failure names only the field on the wide event %#",
  async (data, address, reason) => {
    const { eventOf, run, sent } = gmail(routes);
    const bad = await run(
      call(createDraft, {
        attachments: [
          { data, filename: "secret-plan.txt", mime_type: "text/plain" },
        ],
        to: ["ada@example.com", address],
      })
    );
    assert.ok(bad._tag === "Failure" && bad.failure instanceof InvalidMessage);
    assert.equal(bad.failure.reason, reason);
    assert.deepEqual(sent, []);
    const event = await eventOf("gmail::drafts::create");
    assert.equal(event?.failure, "InvalidMessage");
    assert.doesNotMatch(JSON.stringify(event), /ada@|bo@|secret-plan|aGk=|!!/u);
  }
);

test("a reply to mail sent to an alias comes from that alias", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? ok({
          ...ORIGINAL,
          payload: {
            headers: [
              { name: "From", value: "Ada <ada@example.com>" },
              { name: "To", value: "bo-work@example.com" },
              { name: "Subject", value: "Plants" },
            ],
          },
        })
      : routes(request)
  );
  await run(call(createDraft, { body: "Yes", reply_to_message_id: "m1" }));
  const message = rawOf(sent.find((each) => each.method === "POST"));
  assert.equal(headerOf(message, "From"), "Bo at work <bo-work@example.com>");
  assert.equal(headerOf(message, "To"), "Ada <ada@example.com>");
});

test("a file is attached from base64, and a message too large is refused before Gmail", async () => {
  const { run, sent } = gmail(routes);
  const small = await run(
    call(createDraft, {
      attachments: [
        {
          data: Buffer.from("a,b").toString("base64"),
          filename: "t.csv",
          mime_type: "text/csv",
        },
      ],
      to: ["ada@example.com"],
    })
  );
  assert.ok(small._tag === "Success");
  assert.match(
    rawOf(sent.at(-1)),
    /Content-Disposition: attachment; filename="t\.csv"/u
  );
  const before = sent.length;
  const large = await run(
    call(createDraft, {
      attachments: [
        {
          data: Buffer.alloc(26 * 1024 * 1024).toString("base64"),
          filename: "big.bin",
          mime_type: "application/octet-stream",
        },
      ],
      to: ["ada@example.com"],
    })
  );
  assert.ok(large._tag === "Failure" && large.failure instanceof TooLarge);
  assert.equal(sent.length, before);
  const broken = await run(
    call(createDraft, {
      attachments: [
        { data: "not base64!", filename: "x", mime_type: "text/plain" },
      ],
    })
  );
  assert.ok(
    broken._tag === "Failure" && broken.failure instanceof InvalidMessage
  );
});

test("an address that is not one is refused", async () => {
  const { run, sent } = gmail(routes);
  const result = await run(call(createDraft, { to: ["ada"] }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof InvalidMessage
  );
  assert.deepEqual(sent, []);
});

test("sending a draft: sent, gone (404), or refused otherwise, told apart", async () => {
  const answers = [
    ok({ id: "m9", labelIds: ["SENT"], threadId: "t1" }),
    refused(404, "Requested entity was not found."),
    refused(400, "Invalid To header"),
  ];
  let next = 0;
  const { run, sent } = gmail((request) =>
    request.method === "GET"
      ? DRAFT
      : (answers[(next += 1) - 1] ?? refused(500, "?"))
  );
  const send = once(sendDraft, { ...SENDABLE, id: "r1" });
  const done = await run(send);
  assert.deepEqual(sent[1]?.body, { id: "r1" });
  assert.equal(sent[1]?.path, "/gmail/v1/users/me/drafts/send");
  assert.ok(done._tag === "Success", JSON.stringify(done));
  assert.deepEqual(done.success, {
    id: "m9",
    label_ids: ["SENT"],
    thread_id: "t1",
  });
  const gone = await run(send);
  assert.ok(gone._tag === "Failure" && gone.failure instanceof DraftNotFound);
  const other = await run(send);
  assert.ok(
    other._tag === "Failure" && other.failure instanceof ServiceRefused
  );
  assert.equal(other.failure.status, 400);
});

test("a send nobody can tell the end of says to look under Sent first, and a refused one does not", async () => {
  for (const [answer, tag, isOpen] of [
    [refused(302, "Found"), "ServiceRefused", true],
    [refused(303, "See Other"), "ServiceRefused", true],
    [refused(503, "Backend Error"), "ServiceRefused", true],
    [ok({ unexpected: true }), "UnexpectedAnswer", true],
    [refused(400, "Invalid To header"), "ServiceRefused", false],
  ] as const) {
    const { run, sent } = gmail((request) =>
      request.method === "GET" ? DRAFT : answer
    );
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const result = await run(once(sendDraft, { ...SENDABLE, id: "r1" }));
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

const CHANGED = ok(draftOf({ message: "m11", text: "Changed" }));
const SENT = ok({ id: "m10", labelIds: ["SENT"], threadId: "t9" });

/**
 * Sends the draft while its sends, and its looks, meet these; `later` is the draft from the second
 * look on.
 */
const sendMeeting = async (
  sends: readonly Meets[],
  {
    later = DRAFT,
    looks: meets = [],
  }: { readonly later?: typeof DRAFT; readonly looks?: readonly Meets[] } = {}
) => {
  const { intercept, steps } = sendsMeet(sends, meets);
  let looks = 0;
  const worker = gmail(
    ({ method }) => {
      if (method !== "GET") {
        return SENT;
      }
      looks += 1;
      return looks === 1 ? DRAFT : later;
    },
    { intercept }
  );
  const result = await worker.run(once(sendDraft, { ...SENDABLE, id: "r1" }));
  return {
    message: result._tag === "Failure" ? result.failure.message : "",
    result,
    steps,
    worker,
    went: () => worker.sent.filter(({ method }) => method !== "GET").length,
  };
};

test("a send that never started is made again only after another look at the draft", async () => {
  const { result, steps, went } = await sendMeeting(["never", "never"]);
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(steps, ["look", "send", "look", "send", "look", "send"]);
  assert.equal(went(), 1);
});

test("a draft changed between two tries does not go out, and sending it needs a new approval", async () => {
  const { result, steps, went, worker } = await sendMeeting(["never"], {
    later: CHANGED,
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
    String(result)
  );
  assert.deepEqual(steps, ["look", "send", "look"]);
  // Neither the approval that was used nor one of another text sends it.
  for (const input of [SENDABLE, { ...SENDABLE, subject: "Changed" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const again = await worker.run(
      call(sendDraft, { ...input, id: "r1" }, fromSession)
    );
    assert.ok(
      again._tag === "Failure" && again.failure._tag === "NeedsPersonApproval",
      String(again)
    );
  }
  assert.equal(went(), 0);
});

test("a look that never starts is made once a try, three in all, and nothing is sent without it", async () => {
  const never = Array.from({ length: 9 }, () => "never" as const);
  const { message, steps, went } = await sendMeeting([], { looks: never });
  assert.deepEqual(steps, ["look", "look", "look"]);
  assert.equal(went(), 0);
  assert.match(message, /nothing was sent/u);
  const second = await sendMeeting([], { looks: ["never"] });
  assert.deepEqual(second.steps, ["look", "look", "send"]);
  assert.equal(second.went(), 1);
});

test("a send that never starts ends after three tries, and says that nothing was sent", async () => {
  const { message, steps, went } = await sendMeeting(
    Array.from({ length: 9 }, () => "never")
  );
  assert.equal(steps.filter((step) => step === "send").length, 3);
  assert.equal(went(), 0);
  assert.match(message, /nothing was sent/u);
  assert.doesNotMatch(message, /under Sent/u);
});

test.each([
  ["its answer was lost", "lost", 1],
  ["it did not start further in than connect", "further", 0],
] as const)(
  "a send is not made again when %s, and says to look under Sent",
  async (_, meets, reached) => {
    const { message, steps, went } = await sendMeeting([meets]);
    assert.deepEqual(steps, ["look", "send"]);
    assert.equal(went(), reached);
    assert.match(message, /look for it under Sent in Gmail/u);
  }
);

test("a failed send says that nothing was sent, or that it may have gone out, never both, and no send goes without its own look", async () => {
  for (const [meets, tries, reached] of [
    ["never", 3, 0],
    ["unfit", 1, 0],
    ["lost", 1, 1],
    ["further", 1, 0],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each spends an approval of the one gate.
    const { message, steps, went } = await sendMeeting(
      Array.from({ length: 9 }, () => meets)
    );
    const isUnsent = meets === "never" || meets === "unfit";
    assert.equal(/nothing was sent/u.test(message), isUnsent, message);
    assert.equal(
      /may have gone out|Nobody can tell/u.test(message),
      !isUnsent,
      message
    );
    assert.deepEqual(
      steps,
      Array.from({ length: tries }, () => ["look", "send"]).flat(),
      meets
    );
    assert.equal(went(), reached, meets);
  }
});

test("connect not knowing Gmail yet took nothing, so the draft is looked at again and then sent once", async () => {
  for (const [unknownAt, expected] of [
    [[1], ["GET", "GET", "POST"]],
    [[2], ["GET", "POST", "GET", "POST"]],
  ] as const) {
    const steps: string[] = [];
    const { run, sent } = gmail(
      ({ method }) => (method === "GET" ? DRAFT : SENT),
      {
        knowsNoGmail: ({ method }) => {
          steps.push(method);
          return unknownAt.some((each) => each === steps.length);
        },
      }
    );
    // oxlint-disable-next-line no-await-in-loop -- each spends an approval of the one gate.
    const result = await run(once(sendDraft, { ...SENDABLE, id: "r1" }));
    assert.ok(result._tag === "Success", String(result));
    assert.deepEqual(steps, expected);
    assert.equal(sent.filter(({ method }) => method !== "GET").length, 1);
  }
});

test.each(["no_gmail", "unknown"] as const)(
  "an approved draft goes out once connect says which way, though it could not at first (%s)",
  async (at_first) => {
    const { run, sent } = gmail(
      ({ method }) => (method === "GET" ? DRAFT : SENT),
      { wayAt: (nth) => (nth === 1 ? at_first : undefined) }
    );
    const result = await run(once(sendDraft, { ...SENDABLE, id: "r1" }));
    assert.ok(result._tag === "Success", String(result));
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET", "POST"]
    );
  }
);

test("a send for which connect found nobody at Gmail did not go out, and is not made again by itself", async () => {
  let tries = 0;
  const { run, sent } = gmail(() => DRAFT, {
    findsNobody: ({ method }) => {
      tries += method === "GET" ? 0 : 1;
      return method !== "GET";
    },
  });
  const result = await run(once(sendDraft, { ...SENDABLE, id: "r1" }));
  assert.ok(result._tag === "Failure", String(result));
  assert.match(result.failure.message, /it could not be reached$/u);
  assert.doesNotMatch(result.failure.message, /may have gone out|under Sent/u);
  assert.equal(tries, 1);
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
});

test("a send nobody can tell the end of says once to look, and where, after why", async () => {
  const LOST = "connect did not answer";
  for (const [answer, why] of [
    [refused(500, "Backend Error"), "had trouble answering"],
    [refused(302, "Found"), "answered with a redirect that was not followed"],
    [undefined, LOST],
  ] as const) {
    const { run } = gmail(
      (request) => (request.method === "GET" ? DRAFT : (answer ?? DRAFT)),
      {
        intercept: ({ functionId, payload }, proceed) =>
          answer === undefined &&
          functionId === "connect::request" &&
          JSON.stringify(payload).includes("/drafts/send")
            ? Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId,
                  message: "too late",
                })
              )
            : proceed,
      }
    );
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const result = await run(once(sendDraft, { ...SENDABLE, id: "r1" }));
    assert.ok(
      result._tag === "Failure" &&
        (result.failure instanceof ServiceRefused ||
          result.failure instanceof ServiceUnavailable)
    );
    assert.equal(
      result.failure.reason,
      `${why}. The mail may have gone out: look for it under Sent in Gmail before sending it again.`
    );
    assert.equal(result.failure.message.match(/\blook/giu)?.length, 1);
  }
});

test("listing drafts reads each one's headers", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/drafts")
      ? ok({
          drafts: [{ id: "d1", message: { id: "m9", threadId: "t1" } }],
          nextPageToken: "n",
        })
      : ok({
          id: "d1",
          message: {
            id: "m9",
            internalDate: "1733565600000",
            payload: {
              headers: [
                { name: "To", value: "ada@example.com" },
                { name: "Subject", value: "Hi" },
              ],
            },
            threadId: "t1",
          },
        })
  );
  const result = await run(call(listDrafts, { limit: 5 }));
  assert.deepEqual(sent[1]?.query, { format: "metadata" });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page_token, "n");
  assert.equal(result.success.drafts[0]?.id, "d1");
  assert.equal(result.success.drafts[0]?.message.subject, "Hi");
});

const LABELS = ok({
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "Label_7", name: "Receipts", type: "user" },
  ],
});

test("archive, read, star and a label by name on messages are one batch change", async () => {
  const { run, sent } = gmail(({ path }) =>
    path.endsWith("/labels")
      ? LABELS
      : ok({
          id: path.slice(-2),
          labelIds: ["INBOX", "Label_7"],
          threadId: "t1",
        })
  );
  const result = await run(
    call(modifyMessages, {
      add_labels: ["receipts"],
      archive: true,
      ids: ["m1", "m2"],
      read: true,
      starred: true,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent.at(-1)?.path, "/gmail/v1/users/me/messages/batchModify");
  assert.deepEqual(sent.at(-1)?.body, {
    addLabelIds: ["STARRED", "Label_7"],
    ids: ["m1", "m2"],
    removeLabelIds: ["INBOX", "UNREAD"],
  });
  assert.deepEqual(result.success, {
    added_label_ids: ["STARRED", "Label_7"],
    before: [
      { label_id: "STARRED", message_ids: [] },
      { label_id: "Label_7", message_ids: ["m1", "m2"] },
      { label_id: "INBOX", message_ids: ["m1", "m2"] },
      { label_id: "UNREAD", message_ids: [] },
    ],
    changed: ["m1", "m2"],
    not_changed: [],
    removed_label_ids: ["INBOX", "UNREAD"],
    trashed: null,
    unknown: [],
  });
});

test("a label that does not exist changes nothing", async () => {
  const { run, sent } = gmail(() => LABELS);
  const result = await run(
    call(modifyMessages, { add_labels: ["Taxes"], ids: ["m1"], trash: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof LabelNotFound
  );
  assert.deepEqual(
    sent.map((each) => each.path),
    ["/gmail/v1/users/me/labels"]
  );
});

test("conversations are changed one by one, by the messages they held", async () => {
  const { run, sent } = gmail(({ path }) => {
    const id = path.slice(-2);
    return ok({ id, messages: [{ id: `m-${id}`, threadId: id }] });
  });
  const result = await run(
    call(modifyThreads, { ids: ["t1", "t2"], read: false, trash: true })
  );
  assert.ok(result._tag === "Success");
  const changes = sent.filter(({ method }) => method === "POST");
  assert.deepEqual(
    changes.map(({ body, path }) => ({ body, path })),
    ["m-t1", "m-t2"].map((id) => ({
      body: { addLabelIds: ["UNREAD", "TRASH"], ids: [id], removeLabelIds: [] },
      path: "/gmail/v1/users/me/messages/batchModify",
    }))
  );
});

test("a filter: criteria and label actions as Gmail keeps them", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/labels")
      ? LABELS
      : ok({
          action: { addLabelIds: ["Label_7"], removeLabelIds: ["INBOX"] },
          criteria: { from: "billing@example.com", hasAttachment: true },
          id: "f1",
        })
  );
  const result = await run(
    call(createFilter, {
      add_labels: ["Receipts"],
      archive: true,
      from: "billing@example.com",
      has_attachment: true,
    })
  );
  assert.deepEqual(sent.at(-1)?.body, {
    action: { addLabelIds: ["Label_7"], removeLabelIds: ["INBOX"] },
    criteria: { from: "billing@example.com", hasAttachment: true },
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "f1");
  assert.equal(result.success.criteria.from, "billing@example.com");
  assert.equal(result.success.criteria.subject, null);
  const listed = await run(call(listFilters, {}));
  assert.ok(listed._tag === "Success");
});

test("a forward carries the original's headers, text and files, and Fwd: once", async () => {
  const { run, sent } = gmail((request) => {
    if (request.path.endsWith("/attachments/att-1")) {
      return ok({ data: Buffer.from("a,b").toString("base64url"), size: 3 });
    }
    if (request.path.endsWith("/messages/m1")) {
      return ok({
        id: "m1",
        payload: {
          headers: [
            { name: "From", value: "Ada <ada@example.com>" },
            { name: "Subject", value: "Plan" },
          ],
          mimeType: "multipart/mixed",
          parts: [
            {
              body: { data: Buffer.from("The plan.").toString("base64url") },
              mimeType: "text/plain",
            },
            {
              body: { attachmentId: "att-1", size: 3 },
              filename: "plan.csv",
              mimeType: "text/csv",
            },
          ],
        },
        threadId: "t1",
      });
    }
    return routes(request);
  });
  const result = await run(
    call(createDraft, {
      body: "See below.",
      forward_message_id: "m1",
      to: ["cy@example.com"],
    })
  );
  assert.ok(result._tag === "Success");
  const message = rawOf(sent.find((each) => each.method === "POST"));
  assert.equal(headerOf(message, "Subject"), "Fwd: Plan");
  assert.match(
    message,
    /Content-Disposition: attachment; filename="plan\.csv"/u
  );
  const textPart = message.split("--=_")[1] ?? message;
  const body = Buffer.from(
    (
      textPart
        .split("\r\n\r\n")
        .find((chunk) => /^[A-Za-z0-9+/=\r\n]+$/u.test(chunk)) ?? ""
    ).replaceAll("\r\n", ""),
    "base64"
  ).toString("utf-8");
  assert.match(
    body,
    /See below\.\r\n\r\n---------- Forwarded message ---------\r\nFrom: Ada <ada@example\.com>/u
  );
  assert.match(body, /The plan\./u);
  const both = await run(
    call(createDraft, { forward_message_id: "m1", reply_to_message_id: "m1" })
  );
  assert.ok(both._tag === "Failure" && both.failure instanceof InvalidMessage);
});

test("a forward with HTML carries the forwarded message in the HTML too", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? ok({
          id: "m1",
          payload: {
            body: { data: Buffer.from("The <plan>.").toString("base64url") },
            headers: [{ name: "Subject", value: "Plan" }],
            mimeType: "text/plain",
          },
          threadId: "t1",
        })
      : routes(request)
  );
  await run(
    call(createDraft, {
      forward_message_id: "m1",
      html: "<p>FYI</p>",
      to: ["cy@example.com"],
    })
  );
  const message = rawOf(sent.find((each) => each.method === "POST"));
  const htmlPart = message.split("Content-Type: text/html")[1] ?? "";
  const encoded =
    (htmlPart.split("\r\n\r\n")[1] ?? "").split("\r\n--")[0] ?? "";
  const html = Buffer.from(encoded.replaceAll("\r\n", ""), "base64").toString(
    "utf-8"
  );
  assert.match(
    html,
    /^<p>FYI<\/p><br><br><div>---------- Forwarded message ---------<br>/u
  );
  assert.match(html, /The &lt;plan&gt;\./u);
});

test("a message over 5 MiB goes to Gmail's upload endpoint, a reply's thread in its metadata", async () => {
  const { run, sent } = gmail(routes);
  const result = await run(
    call(createDraft, {
      attachments: [
        {
          data: Buffer.alloc(4 * 1024 * 1024, 7).toString("base64"),
          filename: "big.bin",
          mime_type: "application/octet-stream",
        },
      ],
      body: "Here it is",
      reply_to_message_id: "m1",
    })
  );
  assert.ok(result._tag === "Success");
  const upload = sent.find((each) => each.method === "POST");
  assert.equal(upload?.path, "/upload/gmail/v1/users/me/drafts");
  assert.deepEqual(upload?.query, { uploadType: "multipart" });
  assert.equal(upload?.body, undefined);
  const contentType = upload?.content_type ?? "";
  const boundary =
    /boundary="(?<b>[^"]+)"$/u.exec(contentType)?.groups?.b ?? "";
  assert.match(contentType, /^multipart\/related; boundary=/u);
  const bytes = Buffer.from(upload?.body_base64 ?? "", "base64").toString(
    "latin1"
  );
  const parts = bytes.split(`--${boundary}`);
  assert.equal(parts.length, 4, "preamble, metadata, message, closing");
  assert.match(parts[1] ?? "", /Content-Type: application\/json/u);
  assert.match(parts[1] ?? "", /"threadId":"t1"/u);
  assert.match(parts[2] ?? "", /^\r\nContent-Type: message\/rfc822\r\n\r\n/u);
  assert.match(parts[2] ?? "", /^Subject: Re: Plants$/mu);
});
