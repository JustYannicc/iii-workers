// What goes out is bytes: an address or another mail's id in any letters arrives as it was given,
// from every function that writes a mail, and nothing in them ends a header's line.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import {
  createDraft,
  howToUnsubscribe,
  InvalidMessage,
  sendDraft,
  unsubscribe,
  updateDraft,
} from "../src/contracts.ts";
import { treeOf } from "../src/mime-tree.ts";
import { allowed, runs } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";
import { b64 } from "./harness.ts";

/** Letters whose lower half is another letter, a line feed or a carriage return. */
const ADDRESSES = [
  "\u0142ob@example.com",
  "\u0430@example.com",
  "ada@b\u00FCro.example.com",
  "a\u010Ab@example.com",
  "a\u010Db@example.com",
  "\u{1F600}@example.com",
];

type Json = typeof Schema.Json.Type;
const Raw = Schema.Struct({ raw: Schema.String });
const Sending = Schema.Union([Schema.Struct({ message: Raw }), Raw]);
/** The mail a request carries, read as whoever gets it would. */
const mailIn = (body: Sent["body"]) => {
  const sent = Schema.decodeUnknownSync(Sending)(body);
  const raw = "message" in sent ? sent.message.raw : sent.raw;
  const bytes = Buffer.from(raw, "base64url");
  assert.ok(Buffer.from(bytes.toString("utf-8")).equals(bytes));
  return treeOf(bytes.toString("utf-8"));
};
type Mail = ReturnType<typeof mailIn>;
const namesIn = ({ fields }: Mail) => fields.map(({ name }) => name);
const lineOf = ({ fields }: Mail, name: string) =>
  fields.find((field) => field.name === name)?.written;

const HEAD = "Subject: Hi\r\nTo: Ada <ada@example.com>\r\n";
/** Gmail with a mail of these headers as message m1, and a draft r1. */
const gmailWith =
  (headers: Readonly<Record<string, string>>) =>
  ({ method, path, query }: Sent): Json => {
    if (path.endsWith("/settings/sendAs")) {
      return { sendAs: [{ isPrimary: true, sendAsEmail: "bo@example.com" }] };
    }
    if (method === "GET" && path.endsWith("/messages/m1")) {
      return {
        id: "m1",
        payload: {
          body: { data: b64("News"), size: 4 },
          headers: Object.entries(headers).map(([name, value]) => ({
            name,
            value,
          })),
          mimeType: "text/plain",
        },
        threadId: "t5",
      };
    }
    if (method === "POST" && path.endsWith("/messages/send")) {
      return { id: "m2", labelIds: ["SENT"], threadId: "t5" };
    }
    return query?.format === "raw"
      ? {
          id: "r1",
          message: { id: "m9", raw: b64(`${HEAD}\r\nHi`), threadId: "t9" },
        }
      : draftOf();
  };

const from = (address: string, more: Readonly<Record<string, string>> = {}) =>
  gmailWith({
    From: address,
    "Message-ID": "<a1@example.com>",
    Subject: "News",
    ...more,
  });

test("a draft, a change, a reply and a forward go to the address given, letter for letter", async () => {
  for (const address of ADDRESSES) {
    const cases = [
      // oxlint-disable-next-line no-await-in-loop -- one address after the other.
      await runs(
        createDraft,
        { body: "Hi", to: [address] },
        from("ada@example.com")
      ),
      // oxlint-disable-next-line no-await-in-loop -- one address after the other.
      await runs(
        updateDraft,
        { id: "r1", to: [address] },
        from("ada@example.com")
      ),
      // oxlint-disable-next-line no-await-in-loop -- one address after the other.
      await runs(
        createDraft,
        { body: "Hi", reply_to_message_id: "m1" },
        from(address)
      ),
      // oxlint-disable-next-line no-await-in-loop -- one address after the other.
      await runs(
        updateDraft,
        { id: "r1", reply_to_message_id: "m1" },
        from(address)
      ),
      // oxlint-disable-next-line no-await-in-loop -- one address after the other.
      await runs(
        createDraft,
        { body: "Hi", forward_message_id: "m1", to: [address] },
        from(address)
      ),
    ];
    for (const { changes, result } of cases) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const mail = mailIn(changes[0]?.body);
      assert.equal(lineOf(mail, "to"), `To: ${address}`);
      assert.ok(!namesIn(mail).includes("bcc"));
    }
  }
});

test("copies and blind copies too, with a name beside them", async () => {
  const [given = ""] = ADDRESSES;
  const { changes } = await runs(
    createDraft,
    { bcc: [given], body: "Hi", cc: [`J\u00FCrg <${given}>`], to: [given] },
    from("ada@example.com")
  );
  const mail = mailIn(changes[0]?.body);
  assert.equal(lineOf(mail, "bcc"), `Bcc: ${given}`);
  assert.match(
    lineOf(mail, "cc") ?? "",
    /^Cc: =\?UTF-8\?B\?\S+\?= <\u0142ob@/u
  );
});

test("another mail's id stays one line, and one with a control character is refused", async () => {
  for (const letter of ["\u010A", "\u010D", "\u0142", "\u00FC"]) {
    const id = `<x@example.com>${letter}Bcc: evil@example.com`;
    const answered = from("ada@example.com", {
      "Message-ID": id,
      References: `<a0${letter}@example.com>`,
    });
    for (const { changes, result } of [
      // oxlint-disable-next-line no-await-in-loop -- one letter after the other.
      await runs(
        createDraft,
        { body: "Hi", reply_to_message_id: "m1" },
        answered
      ),
      // oxlint-disable-next-line no-await-in-loop -- one letter after the other.
      await runs(
        updateDraft,
        { id: "r1", reply_to_message_id: "m1" },
        answered
      ),
    ]) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const mail = mailIn(changes[0]?.body);
      assert.equal(lineOf(mail, "in-reply-to"), `In-Reply-To: ${id}`);
      assert.ok(!namesIn(mail).includes("bcc"), namesIn(mail).join(","));
    }
  }
  for (const control of ["\n", "\r", "\r\n ", "\u0000", "\u0007", "\u0085"]) {
    for (const headers of [
      { "Message-ID": `<x@example.com>${control}Bcc: evil@example.com` },
      { "Message-ID": `<x${control}@example.com>` },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one id after the other.
      const { changes, failure } = await runs(
        createDraft,
        { body: "Hi", reply_to_message_id: "m1" },
        from("ada@example.com", headers)
      );
      assert.ok(failure instanceof InvalidMessage, JSON.stringify(control));
      assert.doesNotMatch(failure.message, /evil|example/u);
      assert.deepEqual(changes, []);
    }
  }
  const { failure } = await runs(
    createDraft,
    { body: "Hi", to: ["a\u0001b@example.com"] },
    from("ada@example.com")
  );
  assert.ok(failure instanceof InvalidMessage);
});

/** Gmail with a mail of a list that names a link to leave it. */
const listed = (link: string) =>
  from("news@example.com", { "List-Unsubscribe": `<${link}>` });

test("a mail to leave a list goes to the address its link has, or is none with a control character", async () => {
  for (const address of ADDRESSES) {
    const route = listed(`mailto:${encodeURIComponent(address)}?subject=leave`);
    const input = {
      body: "unsubscribe",
      from: "news@example.com",
      message_id: "m1",
      subject: "leave",
      to: [address],
    };
    // oxlint-disable-next-line no-await-in-loop -- one address after the other.
    const { changes, result } = await allowed(unsubscribe, input, route);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(lineOf(mailIn(changes[0]?.body), "to"), `To: ${address}`);
  }
  for (const link of [
    "mailto:a%0Ab@example.com",
    "mailto:a@example.com%0D%0ABcc:evil@example.com",
    "mailto:a%C2%85b@example.com",
    "mailto:a@example.com?subject=x%0ABcc:evil@example.com",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one link after the other.
    const { result } = await runs(
      howToUnsubscribe,
      { message_id: "m1" },
      listed(link)
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.mail, null, link);
  }
});

test("a send names the draft and writes no mail of its own", async () => {
  const [address = ""] = ADDRESSES;
  const draft = draftOf({}, { To: address });
  const { changes, result } = await allowed(
    sendDraft,
    { ...SENDABLE, id: "r1", to: [address] },
    ({ method }: Sent) =>
      method === "GET"
        ? draft
        : { id: "m9", labelIds: ["SENT"], threadId: "t9" }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    changes.map(({ body }) => body),
    [{ id: "r1" }]
  );
});
