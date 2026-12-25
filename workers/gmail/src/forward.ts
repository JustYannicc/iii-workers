// Forwarding, as Gmail's Forward does: the original's headers and text below the person's own
// words, its files attached again, and "Fwd: " before its subject once.
import { Effect } from "effect";

import { bodyOf } from "./body.ts";
import { header, ME, Message } from "./google.ts";
import { attachmentBytes } from "./messages.ts";
import type { OutgoingFile } from "./mime.ts";
import { answeredText } from "./raw-head.ts";
import { service } from "./service.ts";

export interface Forwarded {
  readonly subject: string;
  readonly text: string;
  readonly files: readonly OutgoingFile[];
}

/** Characters no program shows, which HTML may not hold either. */
const UNPRINTED = /[^\P{Cc}\t\n\r]|\p{Noncharacter_Code_Point}/gu;

/** What a forward of message `id` carries. */
export const forwardOf = (account: string | undefined, id: string) =>
  Effect.gen(function* forward() {
    const original = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: `${ME}/messages/{id}`,
        query: { format: "full" },
      })
      .pipe(service.as(Message));
    const headers = original.payload?.headers ?? [];
    const { attachments, text } = bodyOf(original.payload);
    const files = yield* Effect.forEach(
      attachments.filter((each) => each.attachment_id !== null),
      (each) =>
        attachmentBytes(account, original.id, each.attachment_id ?? "").pipe(
          Effect.map((bytes): OutgoingFile => ({
            bytes,
            filename: each.filename,
            mime_type: (each.mime_type.split(";")[0] ?? "").trim(),
          }))
        )
    );
    const line = (name: string) => {
      const value = header(headers, name);
      return value === null ? [] : [`${name}: ${answeredText(value)}`];
    };
    const subject = answeredText(header(headers, "Subject") ?? "");
    return {
      files,
      subject: /^(?:fwd?|fw):/iu.test(subject.trim())
        ? subject
        : `Fwd: ${subject}`,
      text: [
        "---------- Forwarded message ---------",
        ...line("From"),
        ...line("Date"),
        ...line("Subject"),
        ...line("To"),
        ...line("Cc"),
        "",
        text,
      ]
        .join("\n")
        .replaceAll(UNPRINTED, ""),
    } satisfies Forwarded;
  });
