// A whole message on its way to Gmail. Up to 5 MiB encoded it travels as `raw` in a JSON body; a
// larger one goes to Gmail's upload endpoint (same origin, /upload/...) as multipart/related: the
// JSON metadata (the thread a reply stays in, the labels of an import) and the message itself,
// as bytes through connect.
// https://developers.google.com/workspace/gmail/api/guides/uploads
import { randomBytes } from "node:crypto";

import type { ServiceCall } from "connect/service";

import { MOST_RAW_BYTES } from "./compose-contracts.ts";

type Query = ServiceCall["query"];

/** The request that puts `raw` (base64url) at `path`, `metadata` beside it. */
export const messageRequest = (input: {
  readonly account: string | undefined;
  readonly method: "POST" | "PUT";
  /** Under the API's base, such as /gmail/v1/users/me/drafts. */
  readonly path: string;
  /** The values of the path's placeholders. */
  readonly params?: ServiceCall["params"];
  /** The JSON body without the message, such as { message: { threadId } }. */
  readonly metadata: Readonly<Record<string, unknown>>;
  /** Where `raw` goes inside the JSON body when the message is small. */
  readonly json: (raw: string) => unknown;
  readonly raw: string;
  readonly query?: Query;
}): ServiceCall => {
  if (input.raw.length <= MOST_RAW_BYTES) {
    return {
      account: input.account,
      body: input.json(input.raw),
      method: input.method,
      params: input.params,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
    };
  }
  const boundary = `upload_${randomBytes(12).toString("hex")}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(input.metadata)}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`,
      "utf-8"
    ),
    Buffer.from(input.raw, "base64url"),
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8"),
  ]);
  return {
    account: input.account,
    bytes: {
      base64: body.toString("base64"),
      content_type: `multipart/related; boundary="${boundary}"`,
    },
    method: input.method,
    params: input.params,
    path: `/upload${input.path}`,
    query: { ...input.query, uploadType: "multipart" },
  };
};
