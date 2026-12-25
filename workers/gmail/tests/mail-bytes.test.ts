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

test("an id another program wrote on a line of its own is answered all the same", async () => {
  for (const folded of [
    "\t<x@example.com>",
    "\r\n <x@example.com>",
    "\r\n\t<x@example.com> ",
  ]) {
    const answered = from("ada@example.com", {
      "Message-ID": folded,
      References: `<a0@example.com>\r\n\t<a1@example.com>`,
    });
    for (const { changes, result } of [
      // oxlint-disable-next-line no-await-in-loop -- one id after the other.
      await runs(
        createDraft,
        { body: "Hi", reply_to_message_id: "m1" },
        answered
      ),
      // oxlint-disable-next-line no-await-in-loop -- one id after the other.
      await runs(
        updateDraft,
        { id: "r1", reply_to_message_id: "m1" },
        answered
      ),
    ]) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const mail = mailIn(changes[0]?.body);
      assert.equal(lineOf(mail, "in-reply-to"), "In-Reply-To: <x@example.com>");
      assert.match(
        lineOf(mail, "references") ?? "",
        /<a0@example\.com>\s+<a1@example\.com>\s+<x@example\.com>$/u
      );
    }
  }
});

test("a subject or a name that looks like an encoded word is read as it was given", async () => {
  const subject = "=?UTF-8?Q?Pay=20me?=";
  const { changes, result } = await runs(
    createDraft,
    { body: "Hi", subject, to: [`"${subject}" <ada@example.com>`] },
    from("ada@example.com")
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const mail = mailIn(changes[0]?.body);
  for (const name of ["subject", "to"]) {
    assert.doesNotMatch(lineOf(mail, name) ?? "", /Pay/u);
    assert.match(lineOf(mail, name) ?? "", /[=]\?UTF-8\?B\?/u);
  }
});

const ADA = "Ada <ada@example.com>";
/** Headers of a mail answered in which an entry is not surely one address, and what to give. */
const UNREADABLE = [
  [{ From: "root" }, false, "From", "to"],
  [{ From: "root@localhost" }, false, "From", "to"],
  [
    { From: ADA, "Reply-To": "eve@example.org; bob@example.com" },
    false,
    "Reply-To",
    "to",
  ],
  [
    { From: ADA, "Reply-To": "eve@example.org; Bob <bob@example.com>" },
    false,
    "Reply-To",
    "to",
  ],
  [
    { From: ADA, To: "bo@example.com, eve; Bob <bob@example.com>" },
    true,
    "To",
    "to",
  ],
  [{ Cc: "eve@example.org; bob@example.com", From: ADA }, true, "Cc", "cc"],
  [{ Cc: '"Bob" <b\u200Bob@example.com>', From: ADA }, true, "Cc", "cc"],
] as const;
test.each(UNREADABLE)(
  "a reply that would leave somebody out says so, and goes on once the call names them: %o",
  async (headers, reply_all, where, give) => {
    const answered = gmailWith({ Subject: "News", ...headers });
    const input = { body: "Hi", reply_all, reply_to_message_id: "m1" };
    const made = [
      await runs(createDraft, input, answered),
      await runs(updateDraft, { ...input, id: "r1" }, answered),
    ];
    for (const { changes, failure } of made) {
      assert.ok(failure instanceof InvalidMessage, String(failure));
      assert.ok(failure.message.includes(`: ${where} of the mail answered`));
      assert.ok(failure.message.endsWith(`give ${give}`), failure.message);
      assert.match(failure.message, /with gmail::messages::original/u);
      assert.doesNotMatch(failure.message, /eve|bob|root/u);
      assert.deepEqual(changes, []);
    }
    const named = await runs(
      createDraft,
      { ...input, [give]: ["eve@example.org", "bob@example.com"] },
      answered
    );
    assert.equal(named.failure, undefined);
    assert.match(
      lineOf(mailIn(named.changes[0]?.body), give) ?? "",
      /eve@example\.org,\s+bob@example\.com/u
    );
  }
);

/** Everyone the answer to a mail of these headers is for. */
const answeredTo = async (
  headers: Readonly<Record<string, string>>,
  reply_all = true
) => {
  const { changes, failure } = await runs(
    createDraft,
    { body: "Hi", reply_all, reply_to_message_id: "m1" },
    gmailWith({ Subject: "News", ...headers })
  );
  assert.equal(failure, undefined, JSON.stringify(headers));
  const mail = mailIn(changes[0]?.body);
  return ["to", "cc"].map((name) =>
    [...(lineOf(mail, name) ?? "").matchAll(/[a-z]+@[a-z.]+/gu)].join(" ")
  );
};
const CY = "cy@example.org";
const DI = "di@example.org";

test.each([
  "",
  " ",
  "undisclosed-recipients:;",
  "<Undisclosed-Recipients:;>",
  // The account itself, as a form on its own site writes it.
  "bo@example.com",
])(
  "the sender is answered where Reply-To names nobody else: %o",
  async (reply) => {
    const headers = {
      From: ADA,
      "Reply-To": reply,
      To: `bo@example.com, ${CY}`,
    };
    assert.deepEqual(await answeredTo(headers), [`ada@example.com ${CY}`, ""]);
    assert.deepEqual(await answeredTo(headers, false), ["ada@example.com", ""]);
    const unread = await runs(
      createDraft,
      { body: "Hi", reply_all: true, reply_to_message_id: "m1" },
      gmailWith({ ...headers, From: "Ada, Support <ada@example.com>" })
    );
    assert.ok(unread.failure instanceof InvalidMessage);
    assert.match(unread.failure.message, /: From of the mail answered/u);
  }
);

test("a Reply-To that names somebody else is answered instead of the sender", async () => {
  assert.deepEqual(await answeredTo({ From: ADA, "Reply-To": CY }), [CY, ""]);
});

test.each([
  [`Friends: ${CY}, Di <${DI}>;`, `${CY} ${DI}`],
  [`"My Friends": ${CY};, ${DI}`, `${CY} ${DI}`],
  [`Friends: ;, ${CY}, Others: ${DI};`, `${CY} ${DI}`],
  [`${CY}, Di <${DI}>;`, `${CY} ${DI}`],
  [`${CY};`, CY],
  ["<Undisclosed-Recipients:;>", ""],
  ["", ""],
])("everyone in a group is answered: %o", async (list, everyone) => {
  assert.deepEqual(await answeredTo({ Cc: list, From: ADA }), [
    "ada@example.com",
    everyone,
  ]);
  assert.deepEqual(await answeredTo({ From: ADA, To: list }), [
    ["ada@example.com", everyone].join(" ").trim(),
    "",
  ]);
});

test.each([
  // Never closed, so nobody knows what is in it.
  `Friends: ${CY}, ${DI}`,
  // Something stands between or after.
  `Friends: ${CY}; ${DI}`,
  `Friends: ${CY}; ${DI};`,
  `Friends: ${CY}, eve@example.org; ${DI}`,
  `eve@example.org; ${CY};`,
  `eve@example.org;, ${CY}`,
  // Its name is somebody.
  `"eve@example.org": ${CY};`,
  `=?UTF-8?Q?eve=40example.org?=: ${CY};`,
  `eve@example.org: ${CY};`,
  `Friends: "eve, ${CY};`,
  `Friends: ${CY} (eve;`,
  `mailto:${CY}`,
])("what is no group for sure is refused: %o", async (list) => {
  for (const headers of [
    { Cc: list, From: ADA },
    { From: ADA, "Reply-To": list },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const { changes, failure } = await runs(
      createDraft,
      { body: "Hi", reply_all: true, reply_to_message_id: "m1" },
      gmailWith({ Subject: "News", ...headers })
    );
    assert.ok(failure instanceof InvalidMessage, list);
    assert.doesNotMatch(failure.message, /eve|cy|di@/u);
    assert.deepEqual(changes, []);
  }
});

test("an ordinary reply is not held up by a quoted name, a list of nobody or a second To", async () => {
  const { changes, failure } = await runs(
    createDraft,
    { body: "Hi", reply_all: true, reply_to_message_id: "m1" },
    ({ method, path, ...rest }) => {
      const answered = gmailWith({})({ method, path, ...rest });
      return path.endsWith("/messages/m1")
        ? {
            id: "m1",
            payload: {
              headers: [
                {
                  name: "From",
                  value:
                    '"eve@example.org via Garden; Club" <club@example.com>',
                },
                { name: "To", value: "undisclosed-recipients:;" },
                { name: "To", value: "cy@example.com" },
                { name: "Cc", value: "'di@example.com' <di@example.com>" },
              ],
              mimeType: "text/plain",
            },
            threadId: "t5",
          }
        : answered;
    }
  );
  assert.equal(failure, undefined);
  const mail = mailIn(changes[0]?.body);
  assert.match(
    lineOf(mail, "to") ?? "",
    /club@example\.com.*cy@example\.com/su
  );
  assert.match(lineOf(mail, "cc") ?? "", /di@example\.com/u);
});

/** What a reader makes of a header this worker writes: its encoded words decoded. */
const readIn = (mail: Mail, name: string) =>
  (lineOf(mail, name) ?? "")
    .replaceAll(/\?=\s+=\?UTF-8\?B\?/gu, "")
    .replaceAll(/[=]\?UTF-8\?B\?(?<text>[^?]*)\?=/gu, (_, text: string) =>
      Buffer.from(text, "base64").toString()
    );
test("a name and a subject answered or forwarded read as in their mail, handed on encoded or not", async () => {
  for (const [name, subject] of [
    ["J\u00FCrg", "Gr\u00FC\u00DFe"],
    ["=?UTF-8?Q?J=C3=BCrg?=", "=?UTF-8?Q?Gr=C3=BC=C3=9Fe?="],
    ["=?iso-8859-1?Q?J=FCrg?=", "=?UTF-8?B?R3LDvA==?= =?UTF-8?B?w59l?="],
  ] as const) {
    const answered = from(`${name} <j@example.org>`, { Subject: subject });
    for (const [input, start] of [
      [{ reply_to_message_id: "m1" }, "Re"],
      [{ forward_message_id: "m1", to: ["ada@example.com"] }, "Fwd"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
      const { changes, result } = await runs(
        createDraft,
        { body: "Hi", ...input },
        answered
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const mail = mailIn(changes[0]?.body);
      assert.equal(
        readIn(mail, "subject"),
        `Subject: ${start}: Gr\u00FC\u00DFe`
      );
      if (start === "Re") {
        assert.equal(readIn(mail, "to"), "To: J\u00FCrg <j@example.org>");
      } else {
        const text = Buffer.from(mail.body, "base64").toString();
        assert.match(text, /^From: J\u00FCrg <j@example\.org>$/mu);
        assert.match(text, /^Subject: Gr\u00FC\u00DFe$/mu);
      }
    }
  }
});

test("what an encoded word hides ends no line and names nobody else", async () => {
  const { changes, result } = await runs(
    createDraft,
    { body: "Hi", reply_to_message_id: "m1" },
    from("=?UTF-8?Q?Ada=0D=0ABcc:_eve=40example.org=2C?= <ada@example.com>", {
      Subject: "=?UTF-8?Q?Hi=0D=0ABcc:_eve=40example.org?=",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const mail = mailIn(changes[0]?.body);
  assert.ok(!namesIn(mail).includes("bcc"), namesIn(mail).join(","));
  assert.match(lineOf(mail, "to") ?? "", /<ada@example\.com>$/u);
});

test("a mail that names nobody gets no answer to nobody, in a new draft or one that had a To", async () => {
  const answered = gmailWith({ Subject: "News" });
  const input = { body: "Hi", reply_to_message_id: "m1" };
  for (const { changes, failure } of [
    await runs(createDraft, input, answered),
    await runs(updateDraft, { ...input, id: "r1" }, answered),
  ]) {
    assert.ok(failure instanceof InvalidMessage, String(failure));
    assert.match(failure.message, /names nobody to answer.* give to$/u);
    assert.deepEqual(changes, []);
  }
});

test("two headers with half a quote each hide nobody", async () => {
  const { changes, failure } = await runs(
    createDraft,
    { body: "Hi", reply_all: true, reply_to_message_id: "m1" },
    (sent) =>
      sent.path.endsWith("/messages/m1")
        ? {
            id: "m1",
            payload: {
              headers: [
                { name: "From", value: ADA },
                { name: "To", value: '"Cy <cy@example.com>' },
                { name: "To", value: 'Di" <di@example.com>' },
              ],
              mimeType: "text/plain",
            },
            threadId: "t5",
          }
        : gmailWith({})(sent)
  );
  if (failure === undefined) {
    const to = lineOf(mailIn(changes[0]?.body), "to") ?? "";
    assert.match(to, /cy@example\.com/u);
    assert.match(to, /di@example\.com/u);
  } else {
    assert.ok(failure instanceof InvalidMessage);
    assert.deepEqual(changes, []);
  }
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
