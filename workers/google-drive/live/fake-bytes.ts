// What the Drive fake does with bytes: answers base64 when connect asks for it, and reads an
// upload's multipart body.
import type { Answer } from "signalbox-connect/testing";

import type { Request } from "./fake-kit.ts";

/** What a file holds, as connect would pass it: text, or base64 when bytes were asked for. */
export const contentOf = (
  request: Request,
  text: string,
  type: string
): Answer =>
  request.answer === "base64"
    ? {
        body: Buffer.from(text, "utf-8").toString("base64"),
        content_type: type,
        status: 200,
      }
    : { body: text, status: 200 };

/** One part of a multipart body: its headers and what follows them. */
const split = (part: string) => {
  const at = part.indexOf("\r\n\r\n");
  return { body: part.slice(at + 4, -2), head: part.slice(0, at) };
};

/** An upload's metadata, bytes and their type: multipart/related, or the bytes alone. */
export const uploaded = (request: Request) => {
  const raw = Buffer.from(request.body_base64 ?? "", "base64");
  const type = request.content_type ?? "application/octet-stream";
  const boundary = /boundary=(?<b>\S+)$/u.exec(type)?.groups?.b;
  if (boundary === undefined) {
    return { bytes: raw, meta: {}, type };
  }
  const [, json = "", media = ""] = raw
    .toString("latin1")
    .split(`--${boundary}`);
  const meta: unknown = JSON.parse(split(json).body || "{}");
  const bytes = split(media);
  return {
    bytes: Buffer.from(bytes.body, "latin1"),
    meta: typeof meta === "object" && meta !== null ? { ...meta } : {},
    type: /Content-Type: (?<t>\S+)/u.exec(bytes.head)?.groups?.t ?? type,
  };
};
