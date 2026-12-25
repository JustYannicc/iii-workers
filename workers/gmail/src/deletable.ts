/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What deleting a draft names: enough for the person to know which draft goes, and to whom it was.
import { Schema } from "effect";

import { everyHeader, header } from "./google.ts";
import type { Message } from "./google.ts";
import { writtenIn } from "./mime.ts";

const People = Schema.Array(Schema.String);

export const Deletable = Schema.Struct({
  bcc: People,
  cc: People,
  message_id: Schema.String.annotate({
    description:
      "The id of its message, which every change of the draft renews.",
  }),
  snippet: Schema.String.annotate({
    description: "How its text begins, as Gmail gives it.",
  }),
  subject: Schema.NullOr(Schema.String),
  to: People.annotate({
    description: "Each with the name the draft gives them.",
  }),
});
export type Deletable = typeof Deletable.Type;

/** What a deletion of this draft has to name; null when Gmail gives it without its headers. */
export const deletableOf = (message: Message): Deletable | null => {
  if (message.payload === undefined) {
    return null;
  }
  const { headers = [] } = message.payload;
  const all = (name: string) => everyHeader(headers, name).flatMap(writtenIn);
  return {
    bcc: all("Bcc"),
    cc: all("Cc"),
    message_id: message.id,
    snippet: message.snippet ?? "",
    subject: header(headers, "Subject"),
    to: all("To"),
  };
};
