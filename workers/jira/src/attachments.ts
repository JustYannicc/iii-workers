// An attachment's file: its details, then its bytes through connect's download. The name goes on
// the answer, never on the wide event; the id, the type and the size do.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { downloadAttachment } from "./contracts.ts";
import { service } from "./service.ts";
import { siteOf } from "./site.ts";

const Details = Schema.Struct({
  filename: Schema.String,
  mimeType: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Schema.Int),
});

export const downloadAttachmentLive = implement(downloadAttachment, (input) =>
  Effect.gen(function* downloadAttachmentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { attachment: input.id });
    const path = `${at.api}/attachment`;
    const id = encodeURIComponent(input.id);
    const details = yield* at
      .send({ method: "GET", path: `${path}/${id}` })
      .pipe(service.as(Details));
    // redirect=false: Jira answers the bytes itself rather than sending to its media store.
    const file = yield* at.download({
      method: "GET",
      path: `${path}/content/${id}`,
      query: { redirect: false },
    });
    const size = Buffer.byteLength(file.base64, "base64");
    const contentType = file.content_type ?? details.mimeType ?? null;
    log.set({ jira: { content_type: contentType, size } });
    return {
      base64: file.base64,
      content_type: contentType,
      name: details.filename,
      size,
    };
  })
);
