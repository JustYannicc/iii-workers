// Gmail holding a draft as it is written, and answering what a real one answers of it: a change is
// read back from what it was sent.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";

import { getDraft, FormattingGoes } from "../src/contracts.ts";
import type { AsksFirst } from "../src/contracts.ts";
import { fieldOf, treeOf } from "../src/mime-tree.ts";
import type { Node } from "../src/mime-tree.ts";
import { fromQuoted } from "../src/raw-head.ts";
import { runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";

export const lines = (...all: readonly string[]) => all.join("\r\n");
const HEAD = [
  "From: Bo <team@example.com>",
  "To: Ada <ada@example.com>",
  "Cc: =?UTF-8?Q?C=C3=A9sar?= <cesar@example.com>,",
  " di@example.com",
  "Bcc: eve@example.com",
  "Reply-To: desk@example.com",
  "Subject: Re: Plans",
  "In-Reply-To: <a1@example.com>",
  "References: <a0@example.com> <a1@example.com>",
  "Date: Thu, 24 Dec 2026 08:00:00 +0100",
  "Message-ID: <old@example.com>",
  "MIME-Version: 1.0",
];
export const PLAIN = lines(
  "Content-Type: text/plain; charset=UTF-8",
  "",
  "Half a tho"
);
export const HTML = lines(
  "Content-Type: text/html; charset=UTF-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  '<p>Half a tho</p><img src=3D"cid:pic1">'
);
export const PICTURE = lines(
  'Content-Type: image/png; name="a.png"',
  "Content-Disposition: inline",
  "Content-ID: <pic1>",
  "Content-Transfer-Encoding: base64",
  "",
  "iVBORw0KGgo="
);
export const PDF = lines(
  "Content-Type: application/pdf",
  "Content-Disposition: attachment; filename*=UTF-8''Pl%C3%A4ne.pdf",
  "Content-Transfer-Encoding: base64",
  "",
  "JVBERi0="
);
export const MAIL = lines(
  "Content-Type: message/rfc822",
  "Content-Disposition: attachment",
  "",
  "Subject: Inner",
  "",
  "Hello"
);
export const multi = (
  kind: string,
  name: string,
  ...parts: readonly string[]
) =>
  lines(
    `Content-Type: multipart/${kind}; boundary="${name}"`,
    "",
    ...parts.flatMap((part) => [`--${name}`, part]),
    `--${name}--`,
    ""
  );
export const LINES = lines(
  "Content-Type: text/html; charset=UTF-8",
  "",
  '<div dir="ltr"><div>Half a tho</div><div><br></div><div>&nbsp;<a href="https://example.com/a">https://example.com/a</a></div></div>'
);
export const ALTERNATIVE = multi("alternative", "alt", PLAIN, LINES);
export const WITH_PICTURE = multi(
  "alternative",
  "alt",
  PLAIN,
  multi("related", "rel", HTML, PICTURE)
);
export const HEADERS = HEAD.flatMap((line) => {
  const colon = line.indexOf(":");
  return line.startsWith(" ")
    ? []
    : [{ name: line.slice(0, colon), value: line.slice(colon + 1).trim() }];
});
export const draftOf = (content: string) => lines(...HEAD, content);

export type Json = typeof Schema.Json.Type;
const NAME = /name\*?=(?:UTF-8'')?"?(?<name>[^";\r\n]+)/u;
const nameOf = (node: Node) =>
  decodeURIComponent(
    ["content-disposition", "content-type"].flatMap(
      (field) => NAME.exec(fieldOf(node, field) ?? "")?.groups?.name ?? []
    )[0] ?? ""
  );
/** What a part holds: Gmail gives it without what it was encoded in to be sent. */
const contentOf = (node: Node) => {
  const how = fieldOf(node, "content-transfer-encoding");
  return how === "base64"
    ? Buffer.from(node.body, "base64")
    : Buffer.from(
        how === "quoted-printable" ? fromQuoted(node.body) : node.body,
        "latin1"
      );
};
/** A part as Gmail gives it in a full answer. */
export const partOf = (node: Node): Json => ({
  body:
    node.parts === null
      ? {
          data: contentOf(node).toString("base64url"),
          size: contentOf(node).length,
        }
      : { size: 0 },
  filename: nameOf(node),
  headers: node.fields.map(({ written }) => {
    const colon = written.indexOf(":");
    return {
      name: written.slice(0, colon),
      value: written.slice(colon + 1).trim(),
    };
  }),
  mimeType: node.type,
  ...(node.parts !== null && { parts: node.parts.map(partOf) }),
});

export const Put = Schema.Struct({
  message: Schema.Struct({ raw: Schema.String, threadId: Schema.String }),
});
/** Gmail with a draft written so; what it says of it is `payload`, or what the worker reads in it. */
export const gmailWith =
  (raw: string, payload?: Json) =>
  ({ body, method, path, query }: Sent): Json | undefined => {
    if (path.endsWith("/settings/sendAs")) {
      return {
        sendAs: [
          { isDefault: true, isPrimary: true, sendAsEmail: "bo@example.com" },
        ],
      };
    }
    if (path.endsWith("/messages/m1")) {
      return {
        id: "m1",
        payload: {
          headers: [
            { name: "From", value: "fay@example.com" },
            { name: "Subject", value: "News" },
            { name: "Message-ID", value: "<b1@example.com>" },
          ],
          mimeType: "text/plain",
        },
        threadId: "t5",
      };
    }
    const now =
      method === "PUT"
        ? Schema.decodeUnknownSync(Put)(body).message
        : {
            raw: Buffer.from(raw, "latin1").toString("base64url"),
            threadId: "t9",
          };
    return {
      id: "r1",
      message: {
        id: "m9",
        threadId: now.threadId,
        ...(query?.format === "raw"
          ? { raw: now.raw }
          : { payload: payload ?? partOf(treeOf(raw)) }),
      },
    };
  };

export const leaves = (node: Node): readonly Node[] =>
  node.parts?.flatMap(leaves) ?? [node];
export const typesOf = (tree: Node) => leaves(tree).map(({ type }) => type);

/** What a caller names of a draft it read, once gmail::drafts::update said what would go. */
export const goingOf = async (
  gmail: Route,
  failure: AsksFirst | FormattingGoes
) => {
  const isFormatted = failure instanceof FormattingGoes;
  const places = isFormatted ? failure.files : (failure.goes ?? []);
  const { result } = await runs(getDraft, { id: "r1" }, gmail);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { deletable, file_bytes, files, message } = result.success;
  const going = files.filter((_, at) => places.includes(at + 1));
  return {
    ...(file_bytes !== undefined && { file_bytes }),
    files_gone: going.flatMap((file) => (file.in_text ? [] : [file.name])),
    message_id: message.id,
    pictures_gone: going.flatMap((file) => (file.in_text ? [file.name] : [])),
    subject_now: deletable?.subject ?? null,
    ...(isFormatted && {
      drop_formatting: true,
      formatting_gone: failure.goes,
    }),
  };
};
