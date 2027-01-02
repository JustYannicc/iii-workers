// Resolve every attachment before even a lookup at Gmail. The rest of the writer sees only files.
import { Effect } from "effect";

import { callersChat, chatFile } from "./chat-file.ts";
import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import type { Compose } from "./compose-contracts.ts";
import { filePart, UnbuildableError } from "./mime.ts";
import type { OutgoingFile } from "./mime.ts";
import { settings } from "./settings.ts";

export type Ready = Omit<Compose, "attachments"> & {
  readonly attachments?: readonly OutgoingFile[];
};

const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/u;
type Attachment = NonNullable<Compose["attachments"]>[number];

const inline = (file: Extract<Attachment, { data: string }>, index: number) => {
  const data = file.data.replaceAll(/\s/gu, "");
  if (!BASE64.test(data)) {
    return Effect.fail(
      new InvalidMessage({ reason: `attachments[${index}].data is not base64` })
    );
  }
  const bytes = Buffer.from(data, "base64");
  return Effect.succeed({
    bytes: Effect.succeed(bytes),
    filename: file.filename,
    mime_type: file.mime_type,
    size: bytes.length,
  });
};

/** File headers and base64 in lines of 76. The final check also counts the text and boundaries. */
const writtenSize = (file: {
  readonly filename: string;
  readonly mime_type: string;
  readonly size: number;
}) =>
  Effect.try({
    try: () => {
      const header = filePart({ ...file, bytes: Buffer.alloc(0) });
      const base64 = Math.ceil(file.size / 3) * 4;
      return (
        header.length + base64 + 2 * Math.max(0, Math.ceil(base64 / 76) - 1)
      );
    },
    catch: (error) =>
      new InvalidMessage({
        reason:
          error instanceof UnbuildableError
            ? error.message
            : "An attachment could not be written.",
      }),
  });

export const resolveAttachments = (
  input: Compose,
  connection: string | undefined
) =>
  Effect.gen(function* resolve() {
    const { attachments, ...message } = input;
    if (attachments === undefined) {
      return message;
    }
    const { maxMessageMegabytes } = yield* settings.get;
    const most = Math.floor(maxMessageMegabytes * 1_000_000);
    let total = 0;
    const chat = yield* Effect.cached(callersChat(connection));
    const files: OutgoingFile[] = [];
    for (const [index, entry] of attachments.entries()) {
      const file =
        "data" in entry
          ? yield* inline(entry, index)
          : yield* chatFile(yield* chat, entry);
      total += yield* writtenSize(file);
      if (total > most) {
        return yield* new TooLarge({ bytes: total, most });
      }
      files.push({
        bytes: yield* file.bytes,
        filename: file.filename,
        mime_type: file.mime_type,
      });
    }
    return { ...message, attachments: files };
  });
