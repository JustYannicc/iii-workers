// A file put into Zendesk for a comment, which others there can open before it is on one.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { AskFailure, asking } from "./asking.ts";
import { service } from "./service.ts";
import { Attachment } from "./shapes.ts";
import { fitted, quoted, whole } from "./words.ts";

const { account } = service;
const Said = Schema.String.check(Schema.isMinLength(1));

const strict = new TextDecoder("utf-8", { fatal: true });
/** How much of a file is read to show its start: more than a line has room for. */
const START = 400;

/** The start of a file's bytes, when they are a text. */
const textOf = (base64: string): string | undefined => {
  let start: string | undefined;
  try {
    const bytes = Uint8Array.from(
      atob(base64.slice(0, START)),
      (byte) => byte.codePointAt(0) ?? 0
    );
    // A character cut in half at the end of what is read is no reason to call it no text.
    const text = strict.decode(bytes, { stream: base64.length > START });
    start = text.includes("\0") ? undefined : text;
  } catch {
    // No text: its size says what can be said.
  }
  return start;
};

/** A file as the person reads it: how large, and how it begins when it is a text. */
const fileOf = (base64: string, most: number) => {
  const size = Math.floor((base64.replaceAll("=", "").length * 3) / 4);
  const text = textOf(base64);
  return `${size} bytes${text === undefined ? "" : `, beginning ${quoted(text.slice(0, START), most, quotedText)}`}`;
};

export const { contract: createUpload, describe: describeCreateUpload } =
  asking({
    title: "Upload a file",
    description:
      "Uploads a file to Zendesk for a comment, and returns the token to pass to zendesk::comments::create, valid for 60 minutes. Until it is on a comment, anybody signed in to this Zendesk can open the file by its address.",
    error: AskFailure,
    id: "zendesk::uploads::create",
    input: Schema.Struct({
      account,
      base64: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u)
      ).annotate({ description: "The file's bytes, base64." }),
      content_type: Said.annotate({ description: "Such as image/png." }),
      file_name: Said,
    }),
    line: (input) =>
      fitted(
        (most) =>
          `Upload the file ${whole(input.file_name)} (${whole(input.content_type)}, ${fileOf(input.base64, most)}) to Zendesk. Anybody signed in there can open it by its address`,
        input.account
      ),
    output: Schema.Struct({ attachment: Attachment, token: Schema.String }),
  });
