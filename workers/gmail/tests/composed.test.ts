// What the worker writes into a draft itself is plain and has no part only some programs show: a reply or a forward it made says all of itself
// in the line, and never sends the person to Gmail for a look the worker gave it.
import assert from "node:assert/strict";

import { Predicate } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { createDraft } from "../src/contracts.ts";
import type { Part } from "../src/google.ts";
import { sendableOf } from "../src/sendable-now.ts";
import { DRAFT } from "./drafts-there.ts";
import { b64, gmail, ok } from "./harness.ts";

/** A built mail as Gmail gives it back: its parts, each with its headers and its content. */
const partOf = (mail: string): Part => {
  const cut = mail.indexOf("\r\n\r\n");
  const headers = mail
    .slice(0, cut)
    .replaceAll(/\r\n[ \t]+/gu, " ")
    .split("\r\n")
    .map((line) => {
      const colon = line.indexOf(":");
      return {
        name: line.slice(0, colon),
        value: line.slice(colon + 1).trim(),
      };
    });
  const body = mail.slice(cut + 4);
  const type =
    headers.find(({ name }) => name === "Content-Type")?.value ?? "text/plain";
  const boundary = /boundary="(?<at>[^"]+)"/u.exec(type)?.groups?.at;
  const bytes = Buffer.from(body, "base64");
  return {
    headers,
    mimeType: type.split(";")[0] ?? "",
    ...(boundary === undefined
      ? {
          body: { data: bytes.toString("base64url"), size: bytes.length },
          parts: [],
        }
      : {
          parts: body
            .split(`--${boundary}`)
            .slice(1, -1)
            .map((part) => partOf(part.trim())),
        }),
  };
};

/** A mail with everything in it that could look like HTML, or like a style, once it is written out. */
const ORIGINALS = {
  html: {
    body: {
      data: b64(
        '<style>p{color:white}</style><table><tr><td style="color:red">Pay <a href="https://example.com/pay">here</a></td></tr></table><ol><li>One</li></ol><pre>  a   b</pre>'
      ),
    },
    mimeType: "text/html",
  },
  plain: {
    body: {
      data: b64(
        "The <plan> & <b style='color:red'>more</b> <!-- see -->\r\n\r\n    four   blanks\r\n\ta tab\r\n one\u0000\u000B\uFFFF &amp; &nbsp; ]]>\r\n> quoted"
      ),
    },
    mimeType: "text/plain",
  },
} as const;

/** What a draft made with `input` says of itself when it is sent. */
const madeWith = async (
  kind: keyof typeof ORIGINALS,
  input: Omit<typeof createDraft.input.Type, "to">
) => {
  const { run, sent } = gmail(({ method, path }) => {
    if (path.endsWith("/settings/sendAs")) {
      return ok({
        sendAs: [{ isPrimary: true, sendAsEmail: "bo@example.com" }],
      });
    }
    return method === "GET"
      ? ok({
          id: "m1",
          payload: {
            ...ORIGINALS[kind],
            headers: [
              { name: "From", value: "Ada <ada@example.com>" },
              { name: "Subject", value: "Plan" },
              { name: "Message-ID", value: "<m1@example.com>" },
            ],
          },
          threadId: "t1",
        })
      : DRAFT;
  });
  const result = await run(
    call(createDraft, { ...input, to: ["cy@example.com"] })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const body = sent.find(({ method }) => method === "POST")?.body;
  assert.ok(
    Predicate.hasProperty(body, "message") &&
      Predicate.hasProperty(body.message, "raw") &&
      Predicate.isString(body.message.raw)
  );
  const { sendable } = sendableOf({
    id: "m9",
    payload: partOf(
      Buffer.from(body.message.raw, "base64url").toString("utf-8")
    ),
    threadId: "t9",
  });
  assert.ok(sendable !== null);
  return sendable;
};

const WRITTEN = [
  { body: "See below." },
  { html: "<p>See <b>below</b>.</p>" },
  { html: "<html><body><p>See below.</p></body></html>" },
  { html: '<ul><li>See <a href="https://example.com">below</a></li></ul>' },
] as const;

test("a reply made here is plain, with and without HTML", async () => {
  for (const own of WRITTEN) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const sendable = await madeWith("html", {
      ...own,
      reply_to_message_id: "m1",
    });
    assert.equal(sendable.formatted, false, JSON.stringify(own));
    assert.equal(sendable.other_plain_text, false, JSON.stringify(own));
    assert.equal(sendable.is_answer, true);
  }
});

test("a forward made here is plain, with and without HTML, whatever it forwards", async () => {
  for (const kind of ["html", "plain"] as const) {
    for (const own of [{}, ...WRITTEN]) {
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      const sendable = await madeWith(kind, {
        ...own,
        forward_message_id: "m1",
      });
      const what = `${kind} ${JSON.stringify(own)}`;
      assert.equal(sendable.formatted, false, what);
      assert.equal(sendable.other_plain_text, false, what);
      assert.match(
        sendable.starts_with,
        /---------- Forwarded message ---------\s+From: Ada <ada@example\.com>/u,
        what
      );
    }
  }
});

test("the caller's own style is still one to look at in Gmail", async () => {
  const sendable = await madeWith("plain", {
    forward_message_id: "m1",
    html: '<p style="color:white">See below.</p>',
  });
  assert.equal(sendable.formatted, true);
});
