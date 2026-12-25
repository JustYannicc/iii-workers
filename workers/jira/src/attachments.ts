// An attachment's file: its details, then its bytes through connect's download. The name goes on
// the answer, never on the wide event; the id, the type and the size do.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { downloadAttachment } from "./contracts.ts";
import { service } from "./service.ts";
import { API, siteOf } from "./site.ts";
import type { Where } from "./site.ts";

const Details = Schema.Struct({
  filename: Schema.String,
  mimeType: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Schema.Int),
});

export const downloadAttachmentLive = implement(downloadAttachment, (input) =>
  Effect.gen(function* downloadAttachmentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { attachment: input.id });
    const attachment: Where = {
      params: { id: input.id },
      path: `${API}/attachment/{id}`,
    };
    const details = yield* at
      .send({ method: "GET", ...attachment })
      .pipe(service.as(Details));
    // redirect=false: Jira answers the bytes itself rather than sending to its media store.
    const file = yield* at.download({
      method: "GET",
      params: { id: input.id },
      path: `${API}/attachment/content/{id}`,
      query: { redirect: false },
    });
    const size = Buffer.byteLength(file.base64, "base64");
    const contentType = file.content_type ?? details.mimeType ?? null;
    log.set({
      jira: {
        content_type: contentType,
        file_changed: file.blanked === true,
        size,
      },
    });
    return {
      ...given({ blanked: file.blanked }),
      base64: file.base64,
      content_type: contentType,
      name: details.filename,
      size,
    };
  })
);
