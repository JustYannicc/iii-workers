// A draft as Gmail answers it, and what a send of it says.
import { b64, ok } from "./harness.ts";

export const draftOf = (
  { id = "r1", message = "m9", text = "Happy holidays" } = {},
  headers: Readonly<Record<string, string>> = {}
) => ({
  id,
  message: {
    id: message,
    payload: {
      body: { data: b64(text), size: text.length },
      headers: Object.entries({
        From: "Bo <bo@example.com>",
        Subject: "Hi",
        To: "Ada <ada@example.com>",
        ...headers,
      }).map(([name, value]) => ({ name, value })),
      mimeType: "text/plain",
    },
    threadId: "t9",
  },
});

export const DRAFT = ok(draftOf());

/** What gmail::drafts::get says of it. */
export const SENDABLE = {
  bcc: [],
  cc: [],
  files: [],
  from: "Bo <bo@example.com>",
  formatted: false,
  is_answer: false,
  links_shown_as: [],
  links_to: [],
  message_id: "m9",
  more_characters: 0,
  other_headers: [],
  other_plain_text: false,
  pictures: 0,
  reply_to: [],
  starts_with: "Happy holidays",
  subject: "Hi",
  to: ["Ada <ada@example.com>"],
};
